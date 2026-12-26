"""Module C: depositor pro-rata exposure, exact to the paisa.

Pure integer math. Money is in paisa; ratios are in basis points (10_000 = 100% = 1.00x).
No borrower information is accepted, stored or returned.
"""

from typing import Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_SAFE_INT = 2**53 - 1
BPS = 10_000

# Canonical order: (code, English label, Nepali label).
# This order is also the input order for list/tuple buckets and the tie-break order.
BUCKETS: tuple[tuple[str, str, str], ...] = (
    ("liquid_cash", "Liquid Cash", "तरल नगद"),
    ("productive_loans", "Productive Loans", "उत्पादनशील कर्जा"),
    ("non_productive_loans", "Non-Productive Loans", "अनुत्पादक कर्जा"),
    ("npl", "Non-Performing Loans (NPL)", "निष्क्रिय कर्जा"),
)
BUCKET_CODES = tuple(code for code, _, _ in BUCKETS)


class _StrictModel(BaseModel):
    model_config = ConfigDict(strict=True, frozen=True, extra="forbid", hide_input_in_errors=True)


class ExposureSlice(_StrictModel):
    bucket_code: str
    name_en: str
    name_ne: str
    amount_paisa: int = Field(ge=0, le=MAX_SAFE_INT)
    share_bps: int = Field(ge=0, le=BPS)
    share_display: str


class ProRataExposureResult(_StrictModel):
    total_savings_paisa: int = Field(ge=0, le=MAX_SAFE_INT)
    slices: tuple[ExposureSlice, ...]
    # Primary capital / total NPL, rounded down. None when there are no NPLs.
    equity_cushion_bps: int | None = Field(ge=0, le=MAX_SAFE_INT)
    equity_cushion_display: str

    @model_validator(mode="after")
    def _slices_sum_to_savings(self) -> Self:
        if sum(s.amount_paisa for s in self.slices) != self.total_savings_paisa:
            raise ValueError("slice amounts do not sum to total savings")
        return self


def _require_amount(value: object, name: str) -> int:
    # `type(...) is int` rejects bool, float, Decimal, str and int subclasses.
    if type(value) is not int:
        raise TypeError(f"{name} must be an int (paisa)")
    if not 0 <= value <= MAX_SAFE_INT:
        raise ValueError(f"{name} must be between 0 and 2**53 - 1")
    return value


def _normalise_buckets(buckets: object) -> list[int]:
    # Error messages never echo caller-supplied keys or values, so nothing leaks into logs.
    if isinstance(buckets, dict):
        if set(buckets) != set(BUCKET_CODES):
            raise ValueError(f"asset buckets must have exactly these keys: {BUCKET_CODES}")
        values = [buckets[code] for code in BUCKET_CODES]
    elif isinstance(buckets, (list, tuple)):
        if len(buckets) != len(BUCKETS):
            raise ValueError(f"asset buckets must have exactly {len(BUCKETS)} amounts")
        values = list(buckets)
    else:
        raise TypeError("asset buckets must be a dict, list or tuple")
    return [_require_amount(v, code) for code, v in zip(BUCKET_CODES, values, strict=True)]


def _apportion(total: int, weights: list[int]) -> list[int]:
    """Hamilton largest-remainder split of `total` in proportion to `weights`.

    Ties on remainder go to the earlier bucket. All-zero weights give all zeros.
    """
    weight_sum = sum(weights)
    if weight_sum == 0:
        return [0] * len(weights)
    quotients, remainders = zip(*(divmod(total * w, weight_sum) for w in weights), strict=True)
    parts = list(quotients)
    by_remainder = sorted(range(len(weights)), key=lambda i: (-remainders[i], i))
    for i in by_remainder[: total - sum(parts)]:
        parts[i] += 1
    return parts


def compute_pro_rata_exposure(
    member_savings_paisa: int,
    asset_buckets_paisa: dict[str, int] | list[int] | tuple[int, ...],
    primary_capital_paisa: int,
    total_npl_paisa: int,
) -> ProRataExposureResult:
    """Split one member's savings across the cooperative's four asset buckets.

    Raises TypeError for non-int input or a wrong container type, and ValueError for
    out-of-range amounts, wrong bucket keys/length, savings with no assets to map
    them to, or a cushion ratio too large to serialise safely.
    """
    savings = _require_amount(member_savings_paisa, "member_savings_paisa")
    assets = _normalise_buckets(asset_buckets_paisa)
    capital = _require_amount(primary_capital_paisa, "primary_capital_paisa")
    npl = _require_amount(total_npl_paisa, "total_npl_paisa")

    if savings and not any(assets):
        raise ValueError("cannot allocate savings when every asset bucket is zero")

    amounts = _apportion(savings, assets)
    # Apportioned separately so the displayed percentages total exactly 100.00%.
    shares = _apportion(BPS, assets)

    slices = tuple(
        ExposureSlice(
            bucket_code=code,
            name_en=name_en,
            name_ne=name_ne,
            amount_paisa=amount,
            share_bps=share,
            share_display=f"{share // 100}.{share % 100:02d}%",
        )
        for (code, name_en, name_ne), amount, share in zip(BUCKETS, amounts, shares, strict=True)
    )

    if npl == 0:
        cushion_bps, cushion_display = None, "No NPL"
    else:
        cushion_bps = capital * BPS // npl
        if cushion_bps > MAX_SAFE_INT:
            raise ValueError("equity cushion ratio exceeds 2**53 - 1 basis points")
        cushion_display = f"{cushion_bps // BPS}.{cushion_bps % BPS // 100:02d}x"

    return ProRataExposureResult(
        total_savings_paisa=savings,
        slices=slices,
        equity_cushion_bps=cushion_bps,
        equity_cushion_display=cushion_display,
    )
