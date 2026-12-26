"""Insider-lending bans: CEO household borrowers and director guarantors."""

from app.policy.schemas import CooperativeState, FlaggedField, Rule, TransactionInput

applies_to_tenant_type = "SACCOS"

CEO_CITATION = (
    "NCRA Prudential Directive Ch. 7, para 4.1ka — Prohibition on Loans to CEO and CEO Household"
)
DIRECTOR_CITATION = (
    "NCRA Prudential Directive Ch. 7, para 1.6 — Prohibition on Board Directors "
    "Acting as Loan Guarantors"
)


def check_ceo_household(tx: TransactionInput, coop_state: CooperativeState) -> FlaggedField | None:
    if tx.entry_type != "LOAN_DISBURSEMENT" or tx.member is None:
        return None
    member = tx.member
    in_household = bool(member.household_id) and member.household_id in coop_state.ceo_household_ids
    if not (member.is_ceo or in_household):
        return None
    who = "CEO" if member.is_ceo else "Member of CEO household"
    return FlaggedField(
        field_name="member_id",
        actual_value=f"{who} ({member.member_id})",
        statutory_limit="No loans to the CEO or CEO household",
        legal_citation=CEO_CITATION,
        rule_code="RULE_CEO_HOUSEHOLD_LOAN_BAN",
        severity="HARD_BLOCK",
        message="The borrower is the CEO or shares the CEO's household.",
    )


def check_director_guarantor(
    tx: TransactionInput, coop_state: CooperativeState
) -> FlaggedField | None:
    if tx.entry_type != "LOAN_DISBURSEMENT" or tx.member is None:
        return None
    directors = sorted({g.member_id for g in tx.guarantors if g.is_director})
    if not directors:
        return None
    return FlaggedField(
        field_name="guarantors",
        actual_value=f"Director guarantor(s): {', '.join(directors)}",
        statutory_limit="No board director may act as guarantor",
        legal_citation=DIRECTOR_CITATION,
        rule_code="RULE_DIRECTOR_GUARANTOR_BAN",
        severity="HARD_BLOCK",
        message="Replace every director guarantor with an eligible member.",
    )


RULES = (
    Rule("RULE_CEO_HOUSEHOLD_LOAN_BAN", applies_to_tenant_type, check_ceo_household),
    Rule("RULE_DIRECTOR_GUARANTOR_BAN", applies_to_tenant_type, check_director_guarantor),
)
