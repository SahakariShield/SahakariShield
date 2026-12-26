"""Unsecured loan limits and minimum membership tenure."""

from app.policy.schemas import (
    CooperativeState,
    FlaggedField,
    Rule,
    Severity,
    TransactionInput,
    format_npr,
)

applies_to_tenant_type = "SACCOS"

UNSECURED_CEILING_PAISA = 30_000_000  # NPR 3,00,000
SAVINGS_MULTIPLE = 5
UNSECURED_MIN_DAYS = 180
SECURED_MIN_DAYS = 90
MIN_GUARANTORS = 2

CAP_CITATION = (
    "102-Point Unified Directive & NCRA Standards — Unsecured Loan Cap "
    "(min(5x Regular Savings, NPR 3 Lakh))"
)
TENURE_180_CITATION = (
    "NCRA / 102-Point Unified Directive — Minimum 6-Month (180 Days) Membership "
    "for Unsecured Loans"
)
GUARANTOR_CITATION = (
    "NCRA / 102-Point Unified Directive — Minimum 2 Member Guarantors for Unsecured Loans"
)
TENURE_90_CITATION = (
    "NCRA / NRB SACCOS Directive — Minimum 3-Month (90 Days) Membership for Secured Loans"
)


def _is_loan(tx: TransactionInput) -> bool:
    return tx.entry_type == "LOAN_DISBURSEMENT" and tx.member is not None


def _block(field: str, actual: str, limit: str, citation: str, code: str, message: str):
    severity: Severity = "HARD_BLOCK"
    return FlaggedField(
        field_name=field,
        actual_value=actual,
        statutory_limit=limit,
        legal_citation=citation,
        rule_code=code,
        severity=severity,
        message=message,
    )


def check_amount_cap(tx: TransactionInput, coop_state: CooperativeState) -> FlaggedField | None:
    if not _is_loan(tx) or tx.is_secured:
        return None
    cap = min(SAVINGS_MULTIPLE * tx.member.regular_savings_paisa, UNSECURED_CEILING_PAISA)
    if tx.amount_paisa <= cap:
        return None
    return _block(
        "amount_paisa",
        format_npr(tx.amount_paisa),
        format_npr(cap),
        CAP_CITATION,
        "RULE_UNSECURED_AMOUNT_CAP",
        "Unsecured loan amount exceeds the member's legal cap.",
    )


def _check_tenure(tx: TransactionInput, minimum: int, citation: str, code: str):
    days = (tx.business_date - tx.member.joined_at).days
    if days >= minimum:
        return None
    return _block(
        "joined_at",
        f"{days} days",
        f"{minimum} days",
        citation,
        code,
        "Membership is too new for this type of loan.",
    )


def check_unsecured_tenure(tx: TransactionInput, coop_state: CooperativeState):
    if not _is_loan(tx) or tx.is_secured:
        return None
    return _check_tenure(tx, UNSECURED_MIN_DAYS, TENURE_180_CITATION, "RULE_UNSECURED_MIN_TENURE_180D")


def check_secured_tenure(tx: TransactionInput, coop_state: CooperativeState):
    if not _is_loan(tx) or not tx.is_secured:
        return None
    return _check_tenure(tx, SECURED_MIN_DAYS, TENURE_90_CITATION, "RULE_SECURED_MIN_TENURE_90D")


def check_guarantors(tx: TransactionInput, coop_state: CooperativeState) -> FlaggedField | None:
    if not _is_loan(tx) or tx.is_secured:
        return None
    valid = {g.member_id for g in tx.guarantors} - {tx.member.member_id}
    if len(valid) >= MIN_GUARANTORS:
        return None
    return _block(
        "guarantors",
        f"{len(valid)} valid guarantor(s)",
        f"Minimum {MIN_GUARANTORS} member guarantors",
        GUARANTOR_CITATION,
        "RULE_UNSECURED_MIN_GUARANTORS",
        "Unsecured loans need two distinct guarantors other than the borrower.",
    )


RULES = (
    Rule("RULE_UNSECURED_AMOUNT_CAP", applies_to_tenant_type, check_amount_cap),
    Rule("RULE_UNSECURED_MIN_TENURE_180D", applies_to_tenant_type, check_unsecured_tenure),
    Rule("RULE_UNSECURED_MIN_GUARANTORS", applies_to_tenant_type, check_guarantors),
    Rule("RULE_SECURED_MIN_TENURE_90D", applies_to_tenant_type, check_secured_tenure),
)
