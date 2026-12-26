from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.policy.engine import validate_transaction


def _result(value, method):
    if method == "scalar_one_or_none":
        return SimpleNamespace(scalar_one_or_none=lambda: value)
    return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: value))


@pytest.mark.asyncio
async def test_tier_one_blocks_exposure_above_cap():
    coop_id, member_id = uuid4(), uuid4()
    coop = SimpleNamespace(
        coop_id=coop_id,
        tenant_type="SACCOS",
        primary_capital_paisa=100_000,
    )
    member = SimpleNamespace(member_id=member_id)
    cap = SimpleNamespace(
        rule_code="SINGLE_OBLIGOR_CAP",
        version_tag="baseline-1",
        severity="BLOCK",
        params_jsonb={"cap_bps": 1500},
    )
    db = AsyncMock()
    db.execute.side_effect = [
        _result(coop, "scalar_one_or_none"),
        _result([cap], "scalars"),
        _result(member, "scalar_one_or_none"),
        SimpleNamespace(scalar_one=lambda: 0),
    ]

    result = await validate_transaction(
        {
            "amount_paisa": 15_001,
            "entry_type": "LOAN_DISBURSEMENT",
            "member_id": member_id,
            "payload": {},
        },
        {"coop_id": coop_id},
        db,
    )

    assert result["valid"] is False
    assert result["violations"][0]["rule_code"] == "SINGLE_OBLIGOR_CAP"


@pytest.mark.asyncio
async def test_tier_one_allows_exposure_exactly_at_cap():
    coop_id, member_id = uuid4(), uuid4()
    coop = SimpleNamespace(
        coop_id=coop_id,
        tenant_type="SACCOS",
        primary_capital_paisa=100_000,
    )
    member = SimpleNamespace(member_id=member_id)
    cap = SimpleNamespace(
        rule_code="SINGLE_OBLIGOR_CAP",
        version_tag="baseline-1",
        severity="BLOCK",
        params_jsonb={"cap_bps": 1500},
    )
    db = AsyncMock()
    db.execute.side_effect = [
        _result(coop, "scalar_one_or_none"),
        _result([cap], "scalars"),
        _result(member, "scalar_one_or_none"),
        SimpleNamespace(scalar_one=lambda: 0),
    ]

    result = await validate_transaction(
        {
            "amount_paisa": 15_000,
            "entry_type": "LOAN_DISBURSEMENT",
            "member_id": member_id,
            "interest_spread_pct": "6.00",
            "tenure_months": 12,
            "payload": {},
        },
        {"coop_id": coop_id},
        db,
    )

    assert result["valid"] is True
    assert result["rules_checked"] == ["SINGLE_OBLIGOR_CAP"]


@pytest.mark.asyncio
async def test_cash_transaction_above_nrb_cap_is_blocked():
    coop_id, member_id = uuid4(), uuid4()
    coop = SimpleNamespace(coop_id=coop_id, tenant_type="SACCOS", primary_capital_paisa=1_000_000)
    member = SimpleNamespace(member_id=member_id)
    db = AsyncMock()
    db.execute.side_effect = [
        _result(coop, "scalar_one_or_none"),
        _result([], "scalars"),
        _result(member, "scalar_one_or_none"),
    ]

    result = await validate_transaction(
        {
            "amount_paisa": 50_000_001,
            "entry_type": "DEPOSIT",
            "channel": "CASH",
            "member_id": member_id,
        },
        {"coop_id": coop_id},
        db,
    )

    assert result["valid"] is False
    assert result["violations"][0]["rule_code"] == "NRB_CASH_CAP"


@pytest.mark.asyncio
async def test_post_withdrawal_liquidity_below_fifteen_percent_is_blocked():
    coop_id, member_id = uuid4(), uuid4()
    coop = SimpleNamespace(
        coop_id=coop_id,
        tenant_type="SACCOS",
        primary_capital_paisa=1_000_000,
        total_deposits_paisa=1_000,
        liquid_reserve_paisa=150,
    )
    member = SimpleNamespace(member_id=member_id)
    db = AsyncMock()
    db.execute.side_effect = [
        _result(coop, "scalar_one_or_none"),
        _result([], "scalars"),
        _result(member, "scalar_one_or_none"),
    ]

    result = await validate_transaction(
        {
            "amount_paisa": 1,
            "entry_type": "WITHDRAWAL",
            "channel": "CASH",
            "member_id": member_id,
        },
        {"coop_id": coop_id},
        db,
    )

    assert result["valid"] is False
    assert result["violations"][0]["rule_code"] == "LIQUIDITY_FLOOR"


@pytest.mark.asyncio
async def test_loan_interest_spread_above_six_percent_is_blocked():
    coop_id, member_id = uuid4(), uuid4()
    coop = SimpleNamespace(coop_id=coop_id, tenant_type="SACCOS", primary_capital_paisa=1_000_000)
    member = SimpleNamespace(member_id=member_id)
    db = AsyncMock()
    db.execute.side_effect = [
        _result(coop, "scalar_one_or_none"),
        _result([], "scalars"),
        _result(member, "scalar_one_or_none"),
    ]

    result = await validate_transaction(
        {
            "amount_paisa": 1_000,
            "entry_type": "LOAN_DISBURSEMENT",
            "channel": "BANK_TRANSFER",
            "member_id": member_id,
            "interest_spread_pct": "6.01",
            "tenure_months": 12,
        },
        {"coop_id": coop_id},
        db,
    )

    assert result["valid"] is False
    assert result["violations"][0]["rule_code"] == "INTEREST_SPREAD_CAP"


@pytest.mark.asyncio
async def test_withdrawal_over_member_balance_is_blocked():
    coop_id, member_id = uuid4(), uuid4()
    coop = SimpleNamespace(coop_id=coop_id, tenant_type="SACCOS", primary_capital_paisa=1_000_000)
    member = SimpleNamespace(member_id=member_id, regular_savings_paisa=100)
    db = AsyncMock()
    db.execute.side_effect = [
        _result(coop, "scalar_one_or_none"),
        _result([], "scalars"),
        _result(member, "scalar_one_or_none"),
    ]

    result = await validate_transaction(
        {
            "amount_paisa": 101,
            "entry_type": "WITHDRAWAL",
            "channel": "BANK_TRANSFER",
            "member_id": member_id,
        },
        {"coop_id": coop_id},
        db,
    )

    assert result["valid"] is False
    assert result["violations"][0]["rule_code"] == "MEMBER_OVERDRAFT_BLOCK"
