"""Anti-evergreening rules: interest capitalization, share collateral, spread cap."""

from app.policy.schemas import (
    CooperativeState,
    FlaggedField,
    Rule,
    TransactionInput,
    format_bps,
)

applies_to_tenant_type = "SACCOS"

MAX_SPREAD_BPS = 600
CAPITALIZATION_CITATION = (
    "Cooperatives Act, 2074 s. 50(5) — Prohibition on Interest Capitalization / Evergreening"
)
SHARE_CITATION = (
    "Cooperatives Act, 2074 & NCRA Directive — Prohibition on Cooperative Shares as Loan Collateral"
)
SPREAD_CITATION = (
    "NCRA / 102-Point Unified Directive — Maximum 6.00% (600 bps) Interest Rate Spread"
)


def check_capitalization(tx: TransactionInput, coop_state: CooperativeState) -> FlaggedField | None:
    if tx.entry_type != "LOAN_DISBURSEMENT" or not tx.is_interest_capitalization:
        return None
    return FlaggedField(
        field_name="is_interest_capitalization",
        actual_value="Yes",
        statutory_limit="Not permitted",
        legal_citation=CAPITALIZATION_CITATION,
        rule_code="RULE_INTEREST_CAPITALIZATION_BAN",
        severity="HARD_BLOCK",
        message="Unpaid interest cannot be rolled into new principal.",
    )


def check_share_collateral(
    tx: TransactionInput, coop_state: CooperativeState
) -> FlaggedField | None:
    if tx.entry_type != "LOAN_DISBURSEMENT":
        return None
    collateral = (tx.collateral_type or "").strip().upper()
    if not (tx.uses_share_collateral or collateral == "COOP_SHARES"):
        return None
    return FlaggedField(
        field_name="collateral_type",
        actual_value="Cooperative shares",
        statutory_limit="Shares are not eligible collateral",
        legal_citation=SHARE_CITATION,
        rule_code="RULE_SHARE_COLLATERAL_BAN",
        severity="HARD_BLOCK",
        message="Cooperative shares cannot secure a loan.",
    )


def check_interest_spread(
    tx: TransactionInput, coop_state: CooperativeState
) -> FlaggedField | None:
    if tx.entry_type != "LOAN_DISBURSEMENT" or tx.interest_rate_bps is None:
        return None
    base = coop_state.weighted_avg_deposit_rate_bps
    if tx.interest_rate_bps - base <= MAX_SPREAD_BPS:
        return None
    return FlaggedField(
        field_name="interest_rate_bps",
        actual_value=format_bps(tx.interest_rate_bps),
        statutory_limit=(
            f"{format_bps(base + MAX_SPREAD_BPS)} "
            f"({format_bps(base)} deposit rate + {format_bps(MAX_SPREAD_BPS)} spread)"
        ),
        legal_citation=SPREAD_CITATION,
        rule_code="RULE_INTEREST_SPREAD_600BPS",
        severity="HARD_BLOCK",
        message="Loan interest rate exceeds the permitted spread.",
    )


RULES = (
    Rule("RULE_INTEREST_CAPITALIZATION_BAN", applies_to_tenant_type, check_capitalization),
    Rule("RULE_SHARE_COLLATERAL_BAN", applies_to_tenant_type, check_share_collateral),
    Rule("RULE_INTEREST_SPREAD_600BPS", applies_to_tenant_type, check_interest_spread),
)
