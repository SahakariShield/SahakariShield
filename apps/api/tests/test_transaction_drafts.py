from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import BackgroundTasks, HTTPException

from app.api.v1 import transactions


class ScalarResult:
    def __init__(self, value):
        self.value = value

    def scalar_one_or_none(self):
        return self.value


def make_payload(**overrides):
    values = {
        "amount_paisa": 125000,
        "entry_type": "DEPOSIT",
        "channel": "CASH",
        "member_id": uuid4(),
        "reference_no": "TEST-VOUCHER-001",
        "purpose": "Regression test deposit",
        "guarantor_role": "NONE",
    }
    values.update(overrides)
    return transactions.Tx(**values)


def make_user(user_id=None, role="TELLER"):
    return {"user_id": user_id or uuid4(), "coop_id": uuid4(), "role": role}


@pytest.mark.asyncio
async def test_create_draft_uses_authenticated_maker_and_ignores_client_identity(monkeypatch):
    maker = make_user()
    db = SimpleNamespace(
        execute=AsyncMock(side_effect=[ScalarResult(None), ScalarResult(None)]),
        add=lambda draft: setattr(db, "added_draft", draft),
        flush=AsyncMock(),
    )
    monkeypatch.setattr(
        transactions, "validate_transaction",
        AsyncMock(return_value={"valid": True, "rules_checked": 4}),
    )
    payload = make_payload(payload={"maker_user_id": str(uuid4())})

    response = await transactions.create_draft(payload, maker, db)

    assert response["status"] == "PENDING"
    assert db.added_draft.maker_user_id == maker["user_id"]
    assert not ({"maker_user_id", "checker_user_id", "_maker_user_id"} & set(db.added_draft.transaction_json.get("payload", {})))


@pytest.mark.asyncio
async def test_maker_cannot_approve_or_reject_own_draft():
    maker = make_user(role="MANAGER")
    draft = SimpleNamespace(
        draft_id=uuid4(), coop_id=maker["coop_id"],
        maker_user_id=maker["user_id"], status="PENDING",
    )
    db = SimpleNamespace(execute=AsyncMock(return_value=ScalarResult(draft)))

    with pytest.raises(HTTPException) as approve_error:
        await transactions.approve_draft(draft.draft_id, BackgroundTasks(), maker, db)
    assert approve_error.value.status_code == 403

    with pytest.raises(HTTPException) as reject_error:
        await transactions.reject_draft(draft.draft_id, maker, db)
    assert reject_error.value.status_code == 403


@pytest.mark.asyncio
async def test_approval_posts_persisted_maker_and_authenticated_checker(monkeypatch):
    maker = make_user(role="TELLER")
    checker = {"user_id": uuid4(), "coop_id": maker["coop_id"], "role": "MANAGER"}
    payload = make_payload()
    draft = SimpleNamespace(
        draft_id=uuid4(), coop_id=maker["coop_id"], maker_user_id=maker["user_id"],
        status="PENDING", reference_no=payload.reference_no,
        transaction_json=payload.model_dump(mode="json"), checker_user_id=None,
        ledger_id=None, decided_at=None,
    )
    ledger_id = uuid4()
    db = SimpleNamespace(
        execute=AsyncMock(return_value=ScalarResult(draft)),
        commit=AsyncMock(),
    )
    append = AsyncMock(return_value={"ledger_id": str(ledger_id), "transaction_id": "TX-TEST"})
    monkeypatch.setattr(transactions, "append_entry", append)
    monkeypatch.setattr(transactions, "_ensure_unique_voucher", AsyncMock())
    monkeypatch.setattr(
        transactions, "validate_transaction",
        AsyncMock(return_value={"valid": True, "rules_checked": 4}),
    )

    response = await transactions.approve_draft(
        draft.draft_id, BackgroundTasks(), checker, db
    )

    posted = append.await_args.args[0]
    assert posted["_maker_user_id"] == str(maker["user_id"])
    assert append.await_args.args[1]["user_id"] == checker["user_id"]
    assert draft.status == "COMMITTED"
    assert draft.checker_user_id == checker["user_id"]
    assert draft.ledger_id == ledger_id
    assert response["status"] == "COMMITTED"
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_ordinary_direct_commit_is_disabled():
    user = make_user(role="MANAGER")
    payload = make_payload()

    with pytest.raises(HTTPException) as error:
        await transactions.commit(payload, BackgroundTasks(), user, SimpleNamespace())

    assert error.value.status_code == 409
