"""Pydantic v2 models and formatting helpers for the Tier-1 policy engine.

Money is integer paisa, rates are integer basis points. No floats.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_SAFE_INT = 2**53

# strict=True makes Pydantic reject float, bool and numeric strings.
SignedPaisa = Annotated[int, Field(strict=True, gt=-MAX_SAFE_INT, lt=MAX_SAFE_INT)]
Paisa = Annotated[int, Field(strict=True, ge=0, lt=MAX_SAFE_INT)]
Bps = Annotated[int, Field(strict=True, ge=0, le=1_000_000)]

TenantType = Literal["SACCOS", "AAMA_SAMUHA"]
RuleScope = Literal["ALL", "SACCOS"]
Severity = Literal["SOFT_WARN", "HARD_BLOCK"]
Verdict = Literal["PASS", "SOFT_WARN", "HARD_BLOCK"]
EntryType = Literal[
    "DEPOSIT",
    "WITHDRAWAL",
    "LOAN_DISBURSEMENT",
    "LOAN_REPAYMENT",
    "CORRECTION",
    "AUDIT_DECISION",
]
Channel = Literal["CASH", "BANK_TRANSFER", "CONNECTIPS", "CHEQUE", "INTERNAL"]

BYPASS_ENTRY_TYPES = frozenset({"CORRECTION", "AUDIT_DECISION"})


class _Model(BaseModel):
    model_config = ConfigDict(extra="ignore", from_attributes=True)


class MemberSnapshot(_Model):
    member_id: str
    full_name: str = ""
    joined_at: date
    household_id: str
    is_director: bool = False
    is_ceo: bool = False
    regular_savings_paisa: Paisa = 0
    existing_loan_exposure_paisa: Paisa = 0


class LoanRepaymentSnapshot(_Model):
    repayment_id: str
    loan_id: str
    due_date: date
    due_principal_paisa: Paisa
    due_interest_paisa: Paisa
    paid_at: date | None = None


class LoanSnapshot(_Model):
    loan_id: str
    borrower_id: str
    principal_paisa: Paisa
    outstanding_principal_paisa: Paisa
    sector: str
    is_secured: bool
    repayments: list[LoanRepaymentSnapshot]


class TransactionInput(_Model):
    entry_type: EntryType
    channel: Channel
    business_date: date
    amount_paisa: SignedPaisa
    member: MemberSnapshot | None = None
    source_of_funds_doc: str | None = None
    is_secured: bool = False
    guarantors: list[MemberSnapshot] = Field(default_factory=list)
    interest_rate_bps: Bps | None = None
    sector: str | None = None
    is_interest_capitalization: bool = False
    uses_share_collateral: bool = False
    collateral_type: str | None = None

    @model_validator(mode="after")
    def _check_consistency(self):
        if self.entry_type in BYPASS_ENTRY_TYPES:
            return self
        if self.amount_paisa <= 0:
            raise ValueError("amount_paisa must be > 0 for financial entries")
        if self.entry_type == "LOAN_DISBURSEMENT":
            # Without these checks, member-based rules could be silently bypassed.
            if self.member is None:
                raise ValueError("LOAN_DISBURSEMENT requires member")
            if self.is_secured and (self.collateral_type or "").strip().upper() == "NONE":
                raise ValueError("a secured loan cannot have collateral_type NONE")
        return self


class CooperativeState(_Model):
    coop_id: str
    tenant_type: TenantType
    primary_capital_paisa: SignedPaisa
    weighted_avg_deposit_rate_bps: Bps = 800
    ceo_household_ids: set[str] = Field(default_factory=set)
    liquid_assets_paisa: Paisa = 0
    total_deposits_paisa: Paisa = 0
    productive_loans_paisa: Paisa = 0
    total_loans_paisa: Paisa = 0


class FlaggedField(_Model):
    field_name: str
    actual_value: str
    statutory_limit: str
    legal_citation: str
    rule_code: str
    severity: Severity
    message: str


class PolicyVerdict(_Model):
    verdict: Verdict
    flagged_fields: list[FlaggedField]
    evaluated_rules: list[str]
    skipped_rules: list[str]
    evaluation_us: Annotated[int, Field(strict=True, ge=0)]


class BandSummary(_Model):
    band: Literal["PASS", "SUBSTANDARD", "DOUBTFUL", "LOSS"]
    loan_count: int
    principal_paisa: Paisa
    provision_bps: Bps
    provision_paisa: Paisa


class PortfolioComplianceReport(_Model):
    bands: list[BandSummary]
    total_loan_portfolio_paisa: Paisa
    total_npl_paisa: Paisa
    total_provision_paisa: Paisa
    npl_ratio_bps: Annotated[int, Field(strict=True, ge=0)]
    liquid_assets_ratio_bps: Annotated[int, Field(strict=True, ge=0)]
    productive_loans_ratio_bps: Annotated[int, Field(strict=True, ge=0)]
    npl_compliant: bool
    liquid_assets_compliant: bool
    productive_loans_compliant: bool
    flagged_fields: list[FlaggedField]


@dataclass(frozen=True, slots=True)
class Rule:
    rule_code: str
    applies_to_tenant_type: RuleScope
    check: Callable[[TransactionInput, CooperativeState], FlaggedField | None]


def format_npr(paisa: int) -> str:
    """Format paisa with Nepali digit grouping: 50_000_000 -> 'NPR 5,00,000.00'."""
    sign = "-" if paisa < 0 else ""
    rupees, remainder = divmod(abs(paisa), 100)
    digits = str(rupees)
    head, tail = digits[:-3], digits[-3:]
    groups: list[str] = []
    while head:
        groups.insert(0, head[-2:])
        head = head[:-2]
    return f"NPR {sign}{','.join([*groups, tail])}.{remainder:02d}"


def format_bps(bps: int) -> str:
    """Format basis points as a percentage: 1620 -> '16.20%'."""
    sign = "-" if bps < 0 else ""
    whole, fraction = divmod(abs(bps), 100)
    return f"{sign}{whole}.{fraction:02d}%"
