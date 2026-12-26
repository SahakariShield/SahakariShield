"""Tier-1 policy engine tests. Standalone: no database required."""

import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from pydantic import ValidationError

from app.policy.registry import PolicyRegistry, evaluate
from app.policy.rules.portfolio import compute_portfolio_compliance
from app.policy.schemas import (
    CooperativeState,
    LoanRepaymentSnapshot,
    LoanSnapshot,
    MemberSnapshot,
    TransactionInput,
    format_npr,
)

TODAY = date(2026, 12, 25)
CAPITAL = 2_500_000_000  # NPR 2.5 Crore


def member(member_id="M-1", **overrides):
    data = dict(
        member_id=member_id,
        joined_at=date(2024, 1, 1),
        household_id=f"HH-{member_id}",
        regular_savings_paisa=10_000_000,
    )
    return MemberSnapshot(**{**data, **overrides})


def coop(**overrides):
    data = dict(
        coop_id="patan",
        tenant_type="SACCOS",
        primary_capital_paisa=CAPITAL,
        ceo_household_ids={"HH-CEO"},
        liquid_assets_paisa=3_000_000_000,
        total_deposits_paisa=10_000_000_000,
    )
    return CooperativeState(**{**data, **overrides})


def deposit(amount, **overrides):
    data = dict(
        entry_type="DEPOSIT",
        channel="BANK_TRANSFER",
        business_date=TODAY,
        amount_paisa=amount,
        member=member(),
    )
    return TransactionInput(**{**data, **overrides})


def loan(amount=20_000_000, **overrides):
    data = dict(
        entry_type="LOAN_DISBURSEMENT",
        channel="BANK_TRANSFER",
        business_date=TODAY,
        amount_paisa=amount,
        member=member(),
        guarantors=[member("G-1"), member("G-2")],
        interest_rate_bps=1350,
    )
    return TransactionInput(**{**data, **overrides})


def codes(verdict):
    return {f.rule_code for f in verdict.flagged_fields}


def test_clean_transactions_pass_fast():
    for tx in (deposit(5_000_000), loan()):
        result = evaluate(tx, coop())
        assert result.verdict == "PASS"
        assert result.flagged_fields == []
        assert result.evaluation_us < 50_000


def test_cash_ceiling_and_boundary():
    result = evaluate(deposit(60_000_000, channel="CASH"), coop())
    assert result.verdict == "HARD_BLOCK"
    assert codes(result) == {"RULE_CASH_CEILING_5L"}
    assert "Jan 15, 2026" in result.flagged_fields[0].legal_citation
    assert evaluate(deposit(50_000_000, channel="CASH"), coop()).verdict == "PASS"


def test_source_of_funds():
    assert codes(evaluate(deposit(120_000_000), coop())) == {"RULE_DEPOSIT_SOF_10L"}
    assert codes(evaluate(deposit(120_000_000, source_of_funds_doc="  "), coop())) == {
        "RULE_DEPOSIT_SOF_10L"
    }
    assert evaluate(deposit(120_000_000, source_of_funds_doc="doc-1"), coop()).verdict == "PASS"


def test_single_obligor_limit():
    warn = evaluate(loan(300_000_000, is_secured=True), coop())  # 12%
    assert warn.verdict == "SOFT_WARN"
    assert codes(warn) == {"RULE_SOL_WARN_10PCT"}
    block = evaluate(loan(400_000_000, is_secured=True), coop())  # 16%
    assert block.verdict == "HARD_BLOCK"
    assert codes(block) == {"RULE_SOL_CAP_15PCT"}
    at_cap = evaluate(loan(375_000_000, is_secured=True), coop())  # exactly 15%
    assert codes(at_cap) == {"RULE_SOL_WARN_10PCT"}
    no_capital = evaluate(loan(), coop(primary_capital_paisa=0))
    assert codes(no_capital) == {"RULE_SOL_CAP_15PCT"}


def test_unsecured_amount_caps():
    assert codes(evaluate(loan(40_000_000), coop())) == {"RULE_UNSECURED_AMOUNT_CAP"}
    saver = member(regular_savings_paisa=4_000_000)  # cap NPR 2,00,000
    assert evaluate(loan(20_000_000, member=saver), coop()).verdict == "PASS"
    over = evaluate(loan(20_000_001, member=saver), coop())
    assert codes(over) == {"RULE_UNSECURED_AMOUNT_CAP"}
    assert over.flagged_fields[0].statutory_limit == "NPR 2,00,000.00"


def test_tenure_and_guarantors():
    newish = member(joined_at=TODAY - timedelta(days=179))
    assert codes(evaluate(loan(member=newish), coop())) == {"RULE_UNSECURED_MIN_TENURE_180D"}
    duplicated = [member("G-1"), member("G-1"), member("M-1")]
    assert codes(evaluate(loan(guarantors=duplicated), coop())) == {
        "RULE_UNSECURED_MIN_GUARANTORS"
    }
    recent = member(joined_at=TODAY - timedelta(days=89))
    assert codes(evaluate(loan(member=recent, is_secured=True), coop())) == {
        "RULE_SECURED_MIN_TENURE_90D"
    }


def test_insider_bans():
    directors = [member("G-1", is_director=True), member("G-2")]
    result = evaluate(loan(guarantors=directors), coop())
    assert codes(result) == {"RULE_DIRECTOR_GUARANTOR_BAN"}
    assert "para 1.6" in result.flagged_fields[0].legal_citation
    for borrower in (member(is_ceo=True), member(household_id="HH-CEO")):
        result = evaluate(loan(member=borrower), coop())
        assert codes(result) == {"RULE_CEO_HOUSEHOLD_LOAN_BAN"}
        assert "para 4.1ka" in result.flagged_fields[0].legal_citation


def test_evergreening():
    cases = (
        ({"is_interest_capitalization": True}, "RULE_INTEREST_CAPITALIZATION_BAN"),
        ({"collateral_type": "COOP_SHARES", "is_secured": True}, "RULE_SHARE_COLLATERAL_BAN"),
        ({"interest_rate_bps": 1450}, "RULE_INTEREST_SPREAD_600BPS"),
    )
    for overrides, code in cases:
        result = evaluate(loan(**overrides), coop())
        assert result.verdict == "HARD_BLOCK"
        assert codes(result) == {code}
        assert result.flagged_fields[0].legal_citation
    assert evaluate(loan(interest_rate_bps=1400), coop()).verdict == "PASS"


def test_all_violations_are_collected():
    tx = loan(
        60_000_000,
        channel="CASH",
        guarantors=[member("G-1", is_director=True), member("G-2")],
    )
    result = PolicyRegistry.evaluate(tx, coop())
    assert len(result.flagged_fields) == 3
    assert codes(result) == {
        "RULE_CASH_CEILING_5L",
        "RULE_DIRECTOR_GUARANTOR_BAN",
        "RULE_UNSECURED_AMOUNT_CAP",
    }


def test_liquidity_soft_warning():
    result = evaluate(
        deposit(10_000_000, entry_type="WITHDRAWAL"),
        coop(liquid_assets_paisa=1_500_000_000),
    )
    assert result.verdict == "SOFT_WARN"
    assert codes(result) == {"RULE_LIQUIDITY_FLOOR_15PCT"}


def test_aama_samuha_skips_saccos_rules():
    group = coop(tenant_type="AAMA_SAMUHA")
    result = evaluate(deposit(60_000_000, channel="CASH"), group)
    assert result.verdict == "HARD_BLOCK"
    assert "RULE_SOL_CAP_15PCT" in result.skipped_rules
    risky = loan(400_000_000, member=member(is_ceo=True), is_interest_capitalization=True)
    assert evaluate(risky, group).verdict == "PASS"


def test_correction_and_audit_bypass():
    for entry_type in ("CORRECTION", "AUDIT_DECISION"):
        result = evaluate(deposit(-60_000_000, entry_type=entry_type, channel="CASH"), coop())
        assert result.verdict == "PASS"
        assert result.flagged_fields == []


def test_invalid_input_is_rejected():
    for bad in (50000.0, True, "50000", 0, -1, 2**53):
        with pytest.raises(ValidationError):
            deposit(bad)
    with pytest.raises(ValidationError):
        loan(member=None)
    with pytest.raises(ValidationError):
        loan(is_secured=True, collateral_type="NONE")


def test_npr_formatting():
    assert format_npr(50_000_000) == "NPR 5,00,000.00"
    assert format_npr(1_500_000_000) == "NPR 1,50,00,000.00"
    assert format_npr(5) == "NPR 0.05"


def aged_loan(loan_id, principal, days, sector="NON_PRODUCTIVE"):
    repayment = LoanRepaymentSnapshot(
        repayment_id=f"R-{loan_id}",
        loan_id=loan_id,
        due_date=TODAY - timedelta(days=days),
        due_principal_paisa=principal,
        due_interest_paisa=0,
    )
    return LoanSnapshot(
        loan_id=loan_id,
        borrower_id="M-1",
        principal_paisa=principal,
        outstanding_principal_paisa=principal,
        sector=sector,
        is_secured=True,
        repayments=[repayment],
    )


def test_portfolio_ageing_and_provisioning():
    loans = [
        aged_loan("L-1", 100_000_050, 30, "AGRICULTURE"),
        aged_loan("L-2", 1_000_002, 120),
        aged_loan("L-3", 1_000_001, 240),
        aged_loan("L-4", 999_999, 400),
    ]
    report = compute_portfolio_compliance(loans, 2_000, 10_000, TODAY)
    assert [b.loan_count for b in report.bands] == [1, 1, 1, 1]
    assert [b.provision_paisa for b in report.bands] == [1_000_001, 250_001, 500_001, 999_999]
    assert report.total_loan_portfolio_paisa == 103_000_052
    assert report.total_npl_paisa == 3_000_002
    assert report.total_provision_paisa == 2_750_002
    assert report.npl_ratio_bps == 291
    assert report.liquid_assets_ratio_bps == 2000
    assert report.productive_loans_ratio_bps == 9708
    assert report.npl_compliant and report.liquid_assets_compliant
    assert report.productive_loans_compliant and report.flagged_fields == []


def test_portfolio_breaches_and_band_edges():
    report = compute_portfolio_compliance([aged_loan("L-1", 1_000, 400)], 1_000, 10_000, TODAY)
    assert not report.npl_compliant
    assert not report.liquid_assets_compliant
    assert not report.productive_loans_compliant
    assert len(report.flagged_fields) == 3
    edges = ((90, 0), (91, 1), (180, 1), (181, 2), (365, 2), (366, 3))
    for days, index in edges:
        report = compute_portfolio_compliance([aged_loan("L", 1_000, days)], 0, 0, TODAY)
        assert report.bands[index].loan_count == 1
