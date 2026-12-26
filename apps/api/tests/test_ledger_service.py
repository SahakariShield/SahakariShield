from datetime import date
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.ledger import service
from app.models import LedgerEntry


def _session_with_results(*values):
    session = AsyncMock()
    session.execute.side_effect = [
        SimpleNamespace(scalar_one_or_none=lambda value=value: value) for value in values
    ]
    session.add = Mock()
    return session


@pytest.mark.asyncio
async def test_deposit_commit_updates_member_savings_and_appends_ledger(monkeypatch):
    coop_id, user_id, maker_id, member_id = uuid4(), uuid4(), uuid4(), uuid4()
    member = SimpleNamespace(regular_savings_paisa=100)
    coop = SimpleNamespace(day_end_closed_date=None)
    maker = SimpleNamespace(user_id=maker_id)
    db = _session_with_results(None, coop, maker, None, member)
    monkeypatch.setattr(service, "set_tenant_context", AsyncMock())
    monkeypatch.setattr(
        service,
        "validate_transaction",
        AsyncMock(return_value={"valid": True, "violations": [], "rules_checked": []}),
    )

    result = await service.append_entry(
        {
            "amount_paisa": 25,
            "entry_type": "DEPOSIT",
            "channel": "CASH",
            "member_id": str(member_id),
            "business_date": date(2026, 12, 25),
            "_maker_user_id": str(maker_id),
        },
        {"coop_id": coop_id, "user_id": user_id, "role": "MANAGER"},
        db,
    )

    assert member.regular_savings_paisa == 125
    assert result["seq_no"] == 1
    appended = db.add.call_args.args[0]
    assert isinstance(appended, LedgerEntry)
    assert appended.amount_paisa == 25
    assert appended.hash_version == "v2-expanded"


@pytest.mark.asyncio
async def test_withdrawal_cannot_overdraw_member_savings(monkeypatch):
    coop_id, user_id, maker_id, member_id = uuid4(), uuid4(), uuid4(), uuid4()
    member = SimpleNamespace(regular_savings_paisa=10)
    coop = SimpleNamespace(day_end_closed_date=None)
    maker = SimpleNamespace(user_id=maker_id)
    db = _session_with_results(None, coop, maker, None, member)
    monkeypatch.setattr(service, "set_tenant_context", AsyncMock())
    monkeypatch.setattr(
        service,
        "validate_transaction",
        AsyncMock(return_value={"valid": True, "violations": [], "rules_checked": []}),
    )

    with pytest.raises(HTTPException) as exc:
        await service.append_entry(
            {
                "amount_paisa": 25,
                "entry_type": "WITHDRAWAL",
                "channel": "CASH",
                "member_id": str(member_id),
                "_maker_user_id": str(maker_id),
            },
            {"coop_id": coop_id, "user_id": user_id, "role": "MANAGER"},
            db,
        )

    assert exc.value.status_code == 422
    db.add.assert_not_called()


@pytest.mark.asyncio
async def test_client_payload_cannot_supply_ledger_maker_identity(monkeypatch):
    coop_id, checker_id, forged_maker_id = uuid4(), uuid4(), uuid4()
    coop = SimpleNamespace(day_end_closed_date=None)
    db = _session_with_results(None, coop)
    monkeypatch.setattr(service, "set_tenant_context", AsyncMock())
    monkeypatch.setattr(
        service,
        "validate_transaction",
        AsyncMock(return_value={"valid": True, "violations": [], "rules_checked": []}),
    )

    with pytest.raises(HTTPException) as exc:
        await service.append_entry(
            {
                "amount_paisa": 25,
                "entry_type": "DEPOSIT",
                "channel": "CASH",
                "member_id": str(uuid4()),
                "payload": {"maker_user_id": str(forged_maker_id)},
            },
            {"coop_id": coop_id, "user_id": checker_id, "role": "MANAGER"},
            db,
        )

    assert exc.value.status_code == 422
    assert "server-authenticated maker" in exc.value.detail
    db.add.assert_not_called()
