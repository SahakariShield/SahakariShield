"""Portfolio prudential ratios, 4-band loan ageing and the pre-commit liquidity warning."""

from datetime import date

from app.policy.schemas import (
    MAX_SAFE_INT,
    BandSummary,
    CooperativeState,
    FlaggedField,
    LoanSnapshot,
    PortfolioComplianceReport,
    Rule,
    TransactionInput,
    format_bps,
    format_npr,
)

applies_to_tenant_type = "SACCOS"

MIN_LIQUID_PCT = 15
MAX_NPL_BPS = 500  # compliant only if strictly below
MIN_LIQUID_BPS = 1500
MIN_PRODUCTIVE_BPS = 5000
PRODUCTIVE_SECTORS = frozenset(
    {"PRODUCTIVE", "AGRICULTURE", "SME", "MANUFACTURING", "ENTERPRISE"}
)
# (band, last day overdue included in the band, provision in bps)
BANDS = (
    ("PASS", 90, 100),
    ("SUBSTANDARD", 180, 2500),
    ("DOUBTFUL", 365, 5000),
    ("LOSS", None, 10_000),
)

LIQUIDITY_CITATION = "NCRA / NRB SACCOS Directive — Minimum 15% Liquid Assets Ratio"
NPL_CITATION = "NCRA / NRB SACCOS Directive — Non-Performing Loans Below 5%"
PRODUCTIVE_CITATION = "NCRA / NRB SACCOS Directive — Minimum 50% Productive Sector Lending"


def days_overdue(loan: LoanSnapshot, as_of_date: date) -> int:
    """Age a loan from its earliest unpaid overdue instalment."""
    overdue = [
        r.due_date for r in loan.repayments if r.paid_at is None and r.due_date < as_of_date
    ]
    return (as_of_date - min(overdue)).days if overdue else 0


def _band_for(days: int) -> str:
    return next(name for name, upper, _ in BANDS if upper is None or days <= upper)


def _ratio_bps(numerator: int, denominator: int) -> int:
    return (numerator * 10_000) // denominator if denominator > 0 else 0


def _breach(field: str, actual: str, limit: str, citation: str, code: str, message: str):
    return FlaggedField(
        field_name=field,
        actual_value=actual,
        statutory_limit=limit,
        legal_citation=citation,
        rule_code=code,
        severity="SOFT_WARN",
        message=message,
    )


def compute_portfolio_compliance(
    loans: list[LoanSnapshot],
    liquid_assets_paisa: int,
    total_deposits_paisa: int,
    as_of_date: date,
) -> PortfolioComplianceReport:
    for name, value in (
        ("liquid_assets_paisa", liquid_assets_paisa),
        ("total_deposits_paisa", total_deposits_paisa),
    ):
        if type(value) is not int or not 0 <= value < MAX_SAFE_INT:
            raise ValueError(f"{name} must be a non-negative integer in paisa")

    count = {name: 0 for name, _, _ in BANDS}
    principal = {name: 0 for name, _, _ in BANDS}
    productive = 0

    for loan in loans:
        outstanding = loan.outstanding_principal_paisa
        if outstanding == 0:
            continue  # closed loan
        band = _band_for(days_overdue(loan, as_of_date))
        count[band] += 1
        principal[band] += outstanding
        if loan.sector.strip().upper() in PRODUCTIVE_SECTORS:
            productive += outstanding

    bands = [
        BandSummary(
            band=name,
            loan_count=count[name],
            principal_paisa=principal[name],
            provision_bps=bps,
            provision_paisa=(principal[name] * bps + 5_000) // 10_000,
        )
        for name, _, bps in BANDS
    ]
    total = sum(principal.values())
    npl = total - principal["PASS"]

    npl_bps = _ratio_bps(npl, total)
    liquid_bps = _ratio_bps(liquid_assets_paisa, total_deposits_paisa)
    productive_bps = _ratio_bps(productive, total)

    # With nothing to measure against (zero denominator) there is no breach.
    npl_ok = total == 0 or npl_bps < MAX_NPL_BPS
    liquid_ok = total_deposits_paisa == 0 or liquid_bps >= MIN_LIQUID_BPS
    productive_ok = total == 0 or productive_bps >= MIN_PRODUCTIVE_BPS

    flagged: list[FlaggedField] = []
    if not npl_ok:
        flagged.append(
            _breach(
                "npl_ratio_bps",
                format_bps(npl_bps),
                "Below 5.00%",
                NPL_CITATION,
                "RULE_PORTFOLIO_NPL_5PCT",
                "Non-performing loans are at or above the prudential limit.",
            )
        )
    if not liquid_ok:
        flagged.append(
            _breach(
                "liquid_assets_ratio_bps",
                format_bps(liquid_bps),
                "At least 15.00%",
                LIQUIDITY_CITATION,
                "RULE_LIQUIDITY_FLOOR_15PCT",
                "Liquid assets are below the minimum ratio.",
            )
        )
    if not productive_ok:
        flagged.append(
            _breach(
                "productive_loans_ratio_bps",
                format_bps(productive_bps),
                "At least 50.00%",
                PRODUCTIVE_CITATION,
                "RULE_PORTFOLIO_PRODUCTIVE_50PCT",
                "Productive-sector lending is below the minimum share.",
            )
        )

    return PortfolioComplianceReport(
        bands=bands,
        total_loan_portfolio_paisa=total,
        total_npl_paisa=npl,
        total_provision_paisa=sum(b.provision_paisa for b in bands),
        npl_ratio_bps=npl_bps,
        liquid_assets_ratio_bps=liquid_bps,
        productive_loans_ratio_bps=productive_bps,
        npl_compliant=npl_ok,
        liquid_assets_compliant=liquid_ok,
        productive_loans_compliant=productive_ok,
        flagged_fields=flagged,
    )


def check_liquidity_floor(
    tx: TransactionInput, coop_state: CooperativeState
) -> FlaggedField | None:
    if tx.entry_type not in {"WITHDRAWAL", "LOAN_DISBURSEMENT"}:
        return None
    deposits = coop_state.total_deposits_paisa
    if deposits <= 0:
        return None
    projected = coop_state.liquid_assets_paisa - tx.amount_paisa
    if projected * 100 >= deposits * MIN_LIQUID_PCT:
        return None
    return _breach(
        "amount_paisa",
        f"{format_npr(projected)} liquid after transaction "
        f"({format_bps((projected * 10_000) // deposits)})",
        "At least 15.00% of Total Deposits",
        LIQUIDITY_CITATION,
        "RULE_LIQUIDITY_FLOOR_15PCT",
        "This transaction would push liquid assets below the minimum ratio.",
    )


RULES = (Rule("RULE_LIQUIDITY_FLOOR_15PCT", applies_to_tenant_type, check_liquidity_floor),)
