"""Cash ceiling and source-of-funds rules (apply to every tenant type)."""

from app.policy.schemas import (
    CooperativeState,
    FlaggedField,
    Rule,
    TransactionInput,
    format_npr,
)

applies_to_tenant_type = "ALL"

CASH_CEILING_PAISA = 50_000_000  # NPR 5,00,000
SOF_THRESHOLD_PAISA = 100_000_000  # NPR 10,00,000
CASH_CITATION = "Nepal Gazette (Jan 15, 2026) — NPR 5 Lakh Mandatory Cash Transaction Ceiling"
SOF_CITATION = (
    "Cooperatives Act, 2074 s. 52ka — Mandatory Source of Funds Declaration (> NPR 10 Lakh)"
)


def check_cash_ceiling(tx: TransactionInput, coop_state: CooperativeState) -> FlaggedField | None:
    if tx.channel != "CASH" or tx.amount_paisa <= CASH_CEILING_PAISA:
        return None
    return FlaggedField(
        field_name="amount_paisa",
        actual_value=format_npr(tx.amount_paisa),
        statutory_limit=format_npr(CASH_CEILING_PAISA),
        legal_citation=CASH_CITATION,
        rule_code="RULE_CASH_CEILING_5L",
        severity="HARD_BLOCK",
        message="Cash amount exceeds the ceiling; use a banking channel.",
    )


def check_source_of_funds(tx: TransactionInput, coop_state: CooperativeState) -> FlaggedField | None:
    if tx.entry_type != "DEPOSIT" or tx.amount_paisa <= SOF_THRESHOLD_PAISA:
        return None
    if tx.source_of_funds_doc and tx.source_of_funds_doc.strip():
        return None
    return FlaggedField(
        field_name="source_of_funds_doc",
        actual_value=f"Not provided (deposit of {format_npr(tx.amount_paisa)})",
        statutory_limit=f"Required above {format_npr(SOF_THRESHOLD_PAISA)}",
        legal_citation=SOF_CITATION,
        rule_code="RULE_DEPOSIT_SOF_10L",
        severity="HARD_BLOCK",
        message="A source-of-funds document is required for this deposit.",
    )


RULES = (
    Rule("RULE_CASH_CEILING_5L", applies_to_tenant_type, check_cash_ceiling),
    Rule("RULE_DEPOSIT_SOF_10L", applies_to_tenant_type, check_source_of_funds),
)
