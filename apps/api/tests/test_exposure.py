import random

import pytest
from pydantic import ValidationError

from app.intelligence.exposure import (
    BUCKET_CODES,
    MAX_SAFE_INT,
    compute_pro_rata_exposure,
)

ASSETS = [2_000_000_000, 6_000_000_000, 1_500_000_000, 500_000_000]


def amounts(result):
    return [s.amount_paisa for s in result.slices]


def run(savings=10_000_000, assets=ASSETS, capital=1_250_000_000, npl=500_000_000):
    return compute_pro_rata_exposure(savings, assets, capital, npl)


def test_sita_one_lakh():
    result = run()
    assert amounts(result) == [2_000_000, 6_000_000, 1_500_000, 500_000]
    assert [s.share_display for s in result.slices] == ["20.00%", "60.00%", "15.00%", "5.00%"]
    assert result.equity_cushion_bps == 25_000
    assert result.equity_cushion_display == "2.50x"


@pytest.mark.parametrize(
    ("savings", "assets", "expected"),
    [
        (100, [1, 1, 1, 0], [34, 33, 33, 0]),  # equal remainders: earlier bucket wins
        (10, [14, 16, 70, 0], [1, 2, 7, 0]),  # larger remainder beats earlier bucket
        (1, [0, 0, 0, 7], [0, 0, 0, 1]),  # zero buckets never receive paisa
        (0, ASSETS, [0, 0, 0, 0]),
        (0, [0, 0, 0, 0], [0, 0, 0, 0]),
    ],
)
def test_largest_remainder(savings, assets, expected):
    assert amounts(run(savings, assets)) == expected


def test_random_inputs_are_exact_and_within_one_paisa():
    rng = random.Random(20261225)
    for _ in range(5_000):
        savings = rng.randint(0, MAX_SAFE_INT)
        assets = [rng.choice([0, rng.randint(0, 10**6), rng.randint(0, MAX_SAFE_INT)])
                  for _ in range(4)]
        total = sum(assets)
        if total == 0:
            continue
        result = run(savings, assets)
        assert sum(amounts(result)) == savings
        assert sum(s.share_bps for s in result.slices) == 10_000
        for amount, asset in zip(amounts(result), assets, strict=True):
            floor = savings * asset // total
            assert floor <= amount <= floor + (1 if savings * asset % total else 0)


def test_dict_order_does_not_matter():
    mapping = dict(zip(BUCKET_CODES, ASSETS, strict=True))
    reversed_mapping = dict(reversed(mapping.items()))
    assert run(assets=reversed_mapping) == run(assets=mapping) == run(assets=tuple(ASSETS))


@pytest.mark.parametrize(
    ("capital", "npl", "bps", "display"),
    [
        (1_000, 0, None, "No NPL"),
        (0, 1_000, 0, "0.00x"),
        (2, 3, 6_666, "0.66x"),  # rounded down, never overstated
        (999_999, 1_000_000, 9_999, "0.99x"),
    ],
)
def test_equity_cushion(capital, npl, bps, display):
    result = run(capital=capital, npl=npl)
    assert (result.equity_cushion_bps, result.equity_cushion_display) == (bps, display)


@pytest.mark.parametrize(
    ("bad", "error"),
    [(1.0, TypeError), (True, TypeError), ("100", TypeError), (None, TypeError),
     (-1, ValueError), (2**53, ValueError)],
)
@pytest.mark.parametrize("position", ["savings", "asset", "capital", "npl"])
def test_rejects_bad_amounts(position, bad, error):
    kwargs = {"assets": [bad, 1, 1, 1]} if position == "asset" else {position: bad}
    with pytest.raises(error):
        run(**kwargs)


@pytest.mark.parametrize(
    "assets",
    [[1, 2, 3], [1, 2, 3, 4, 5], {"liquid_cash": 1},
     {**dict.fromkeys(BUCKET_CODES, 1), "Ram Bahadur": 1}],
)
def test_rejects_wrong_buckets_without_echoing_input(assets):
    with pytest.raises(ValueError) as caught:
        run(assets=assets)
    assert "Ram" not in str(caught.value)


def test_rejects_unallocatable_savings():
    with pytest.raises(ValueError):
        run(assets=[0, 0, 0, 0])


def test_rejects_oversized_cushion():
    with pytest.raises(ValueError):
        run(capital=MAX_SAFE_INT, npl=1)


def walk(value):
    if isinstance(value, dict):
        for key, item in value.items():
            yield key, item
            yield from walk(item)
    elif isinstance(value, list):
        for item in value:
            yield from walk(item)


def test_output_has_no_floats_and_no_borrower_fields():
    pairs = list(walk(run().model_dump(mode="json")))
    assert not any(isinstance(value, float) for _, value in pairs)
    assert {key for key, _ in pairs} == {
        "total_savings_paisa", "slices", "equity_cushion_bps", "equity_cushion_display",
        "bucket_code", "name_en", "name_ne", "amount_paisa", "share_bps", "share_display",
    }


def test_result_is_immutable():
    with pytest.raises(ValidationError):
        run().total_savings_paisa = 1
