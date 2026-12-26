"""Single Obligor Limit: hard cap 15% and early warning 10% of primary capital."""

from app.policy.schemas import (
    CooperativeState,
    FlaggedField,
    Rule,
    TransactionInput,
    format_bps,
    format_npr,
)

applies_to_tenant_type = "SACCOS"

SOL_CAP_PCT = 15
SOL_WARN_PCT = 10
CAP_CITATION = "NCRA / NRB SACCOS Prudential Directive — 15% Single Obligor Limit (Primary Capital)"
WARN_CITATION = "NCRA Prudential Concentration Early Warning — 10% Single Obligor Threshold"


def _new_exposure(tx: TransactionInput) -> int | None:
    if tx.entry_type != "LOAN_DISBURSEMENT" or tx.member is None:
        return None
    return tx.member.existing_loan_exposure_paisa + tx.amount_paisa


def _describe(exposure: int, capital: int) -> str:
    if capital <= 0:
        return f"{format_npr(exposure)} (primary capital {format_npr(capital)})"
    # Round the displayed share up, so a breach never reads as exactly the limit.
    share_bps = -(-exposure * 10_000 // capital)
    return f"{format_npr(exposure)} ({format_bps(share_bps)} of Primary Capital)"


def check_sol_cap(tx: TransactionInput, coop_state: CooperativeState) -> FlaggedField | None:
    exposure = _new_exposure(tx)
    if exposure is None:
        return None
    capital = coop_state.primary_capital_paisa
    if capital > 0 and exposure * 100 <= capital * SOL_CAP_PCT:
        return None
    return FlaggedField(
        field_name="amount_paisa",
        actual_value=_describe(exposure, capital),
        statutory_limit="15.00% of Primary Capital",
        legal_citation=CAP_CITATION,
        rule_code="RULE_SOL_CAP_15PCT",
        severity="HARD_BLOCK",
        message="Borrower's total exposure would breach the single obligor limit.",
    )


def check_sol_warning(tx: TransactionInput, coop_state: CooperativeState) -> FlaggedField | None:
    exposure = _new_exposure(tx)
    capital = coop_state.primary_capital_paisa
    if exposure is None or capital <= 0:
        return None
    if not capital * SOL_WARN_PCT < exposure * 100 <= capital * SOL_CAP_PCT:
        return None
    return FlaggedField(
        field_name="amount_paisa",
        actual_value=_describe(exposure, capital),
        statutory_limit="10.00% of Primary Capital",
        legal_citation=WARN_CITATION,
        rule_code="RULE_SOL_WARN_10PCT",
        severity="SOFT_WARN",
        message="Borrower's total exposure is approaching the single obligor limit.",
    )


RULES = (
    Rule("RULE_SOL_CAP_15PCT", applies_to_tenant_type, check_sol_cap),
    Rule("RULE_SOL_WARN_10PCT", applies_to_tenant_type, check_sol_warning),
)
