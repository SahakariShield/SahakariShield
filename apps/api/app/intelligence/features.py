"""6-feature behavioral extraction for Lane B anomaly detection.

All currency inputs are integer paisa (1 NPR = 100 paisa).
Floating-point math is strictly isolated inside ML feature vectors and never
written back into ledger balances or statutory policy checks.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

NST = timezone(timedelta(hours=5, minutes=45))
OFFICE_OPEN_MIN = 9 * 60 + 30   # 09:30 NST
OFFICE_CLOSE_MIN = 17 * 60      # 17:00 NST

CASH_HUG_LOW_PAISA = 45_000_000   # NPR 4.5 Lakh
CASH_HUG_HIGH_PAISA = 50_000_000  # NPR 5.0 Lakh

UNSEC_HUG_LOW_PAISA = 27_000_000  # NPR 2.7 Lakh
UNSEC_HUG_HIGH_PAISA = 30_000_000 # NPR 3.0 Lakh

FEATURE_NAMES: tuple[str, ...] = (
    "sol_ratio",
    "cash_ceiling_hug",
    "unsec_cap_hug",
    "off_hours_dev",
    "burst_velocity_7d",
    "evergreen_proximity",
)


@dataclass(frozen=True, slots=True)
class MemberRecord:
    member_id: str
    full_name: str
    household_id: str | None = None
    phone_hash: str | None = None
    bank_acct_hash: str | None = None
    is_director: bool = False
    is_ceo: bool = False


@dataclass(frozen=True, slots=True)
class LoanRecord:
    loan_id: str
    borrower_id: str
    principal_paisa: int
    is_secured: bool
    disbursed_at: datetime
    channel: str = "CASH"
    collateral_parcel_id: str | None = None
    guarantor_1_id: str | None = None
    guarantor_2_id: str | None = None
    ledger_id: str | None = None


@dataclass(frozen=True, slots=True)
class RepaymentRecord:
    repayment_id: str
    loan_id: str
    due_date: date
    paid_at: date | None = None


@dataclass(frozen=True, slots=True)
class FeatureVector:
    loan_id: str
    borrower_id: str
    ledger_id: str | None
    sol_ratio: float
    cash_ceiling_hug: float
    unsec_cap_hug: float
    off_hours_dev: float
    burst_velocity_7d: float
    evergreen_proximity: float

    def to_list(self) -> list[float]:
        return [
            self.sol_ratio,
            self.cash_ceiling_hug,
            self.unsec_cap_hug,
            self.off_hours_dev,
            self.burst_velocity_7d,
            self.evergreen_proximity,
        ]

    def to_dict(self) -> dict[str, float]:
        return {
            "sol_ratio": self.sol_ratio,
            "cash_ceiling_hug": self.cash_ceiling_hug,
            "unsec_cap_hug": self.unsec_cap_hug,
            "off_hours_dev": self.off_hours_dev,
            "burst_velocity_7d": self.burst_velocity_7d,
            "evergreen_proximity": self.evergreen_proximity,
        }


def _to_nst(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(NST)


def _compute_off_hours_dev(disbursed_at: datetime) -> float:
    """Returns hours outside 09:30-17:00 NST (0.0 if within operating hours)."""
    local = _to_nst(disbursed_at)
    minutes = local.hour * 60 + local.minute + local.second / 60.0
    if OFFICE_OPEN_MIN <= minutes <= OFFICE_CLOSE_MIN:
        return 0.0
    if minutes < OFFICE_OPEN_MIN:
        before_open = OFFICE_OPEN_MIN - minutes
        since_close = minutes + (24 * 60 - OFFICE_CLOSE_MIN)
        return round(min(before_open, since_close) / 60.0, 4)
    after_close = minutes - OFFICE_CLOSE_MIN
    until_open = (24 * 60 - minutes) + OFFICE_OPEN_MIN
    return round(min(after_close, until_open) / 60.0, 4)


def _identity_keys(member: MemberRecord | None, borrower_id: str) -> list[tuple[str, str]]:
    keys: list[tuple[str, str]] = [("member", borrower_id)]
    if member is None:
        return keys
    if member.phone_hash:
        keys.append(("phone", member.phone_hash))
    if member.household_id:
        keys.append(("household", member.household_id))
    if member.bank_acct_hash:
        keys.append(("bank_acct", member.bank_acct_hash))
    return keys


def extract_loan_features(
    loans: list[LoanRecord],
    members_by_id: dict[str, MemberRecord],
    repayments: list[RepaymentRecord],
    primary_capital_paisa: int,
) -> list[FeatureVector]:
    """Extracts the 6 behavioral features for every loan in a cooperative."""
    if not loans:
        return []

    # Pre-index disbursed timestamps by borrower and linked identity keys
    # so split-loan smurfing across burner phones / households spikes burst_velocity_7d.
    key_timestamps: dict[tuple[str, str], list[datetime]] = defaultdict(list)
    loan_owner: dict[str, str] = {}
    for loan in loans:
        loan_owner[loan.loan_id] = loan.borrower_id
        ts_nst = _to_nst(loan.disbursed_at)
        member = members_by_id.get(loan.borrower_id)
        for key in _identity_keys(member, loan.borrower_id):
            key_timestamps[key].append(ts_nst)

    # Pre-index overdue repayment closures by borrower and household
    # to detect evergreening (new loan disbursed 0-3 days before closing overdue loan).
    overdue_closures_by_entity: dict[tuple[str, str], list[tuple[str, date]]] = defaultdict(list)
    for rep in repayments:
        if rep.paid_at is None:
            continue
        paid_date = rep.paid_at.date() if isinstance(rep.paid_at, datetime) else rep.paid_at
        if paid_date <= rep.due_date:
            continue
        owner_id = loan_owner.get(rep.loan_id)
        if owner_id is None:
            continue
        overdue_closures_by_entity[("member", owner_id)].append((rep.loan_id, paid_date))
        owner = members_by_id.get(owner_id)
        if owner and owner.household_id:
            overdue_closures_by_entity[("household", owner.household_id)].append(
                (rep.loan_id, paid_date)
            )

    safe_capital = max(primary_capital_paisa, 1)
    window = timedelta(days=7)
    vectors: list[FeatureVector] = []

    for loan in loans:
        member = members_by_id.get(loan.borrower_id)
        ts_nst = _to_nst(loan.disbursed_at)
        disbursed_date = ts_nst.date()

        # 1. Single-obligor ratio of this loan to primary capital
        sol_ratio = loan.principal_paisa / safe_capital

        # 2. Cash ceiling hugging (NPR 4.5L - 5.0L)
        is_cash_like = loan.channel.upper() == "CASH"
        cash_ceiling_hug = (
            1.0
            if (is_cash_like and CASH_HUG_LOW_PAISA <= loan.principal_paisa <= CASH_HUG_HIGH_PAISA)
            else 0.0
        )

        # 3. Unsecured cap hugging (NPR 2.7L - 3.0L)
        unsec_cap_hug = (
            1.0
            if (not loan.is_secured and UNSEC_HUG_LOW_PAISA <= loan.principal_paisa <= UNSEC_HUG_HIGH_PAISA)
            else 0.0
        )

        # 4. Off-hours deviation outside 09:30-17:00 NST
        off_hours_dev = _compute_off_hours_dev(loan.disbursed_at)

        # 5. 7-day burst velocity across borrower & shared identity keys
        max_burst = 1
        for key in _identity_keys(member, loan.borrower_id):
            count = sum(
                1
                for other_ts in key_timestamps[key]
                if abs(ts_nst - other_ts) <= window
            )
            if count > max_burst:
                max_burst = count
        burst_velocity_7d = float(max_burst)

        # 6. Evergreening proximity: 1 / (1 + days) when another overdue loan
        #    for the same borrower/household closes 0-14 days after disbursement
        candidate_closures: list[tuple[str, date]] = list(
            overdue_closures_by_entity.get(("member", loan.borrower_id), [])
        )
        if member and member.household_id:
            candidate_closures.extend(
                overdue_closures_by_entity.get(("household", member.household_id), [])
            )

        best_proximity = 0.0
        for closed_loan_id, paid_date in candidate_closures:
            if closed_loan_id == loan.loan_id:
                continue
            delta_days = (paid_date - disbursed_date).days
            if 0 <= delta_days <= 14:
                prox = 1.0 / (1.0 + delta_days)
                if prox > best_proximity:
                    best_proximity = prox

        vectors.append(
            FeatureVector(
                loan_id=loan.loan_id,
                borrower_id=loan.borrower_id,
                ledger_id=loan.ledger_id,
                sol_ratio=round(sol_ratio, 6),
                cash_ceiling_hug=cash_ceiling_hug,
                unsec_cap_hug=unsec_cap_hug,
                off_hours_dev=off_hours_dev,
                burst_velocity_7d=burst_velocity_7d,
                evergreen_proximity=round(best_proximity, 6),
            )
        )

    return vectors
