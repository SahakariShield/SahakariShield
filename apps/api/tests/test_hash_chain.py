"""TS-01: Acceptance tests for RFC 8785 canonicalizer and SHA-256 hash chain."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
import rfc8785

from app.ledger.canonical import (
    CANONICAL_ENTRY_KEYS,
    MAX_SAFE_INT,
    assert_no_floats,
    build_canonical_entry,
    canonicalize_entry,
)
from app.ledger.hash_chain import (
    DOMAIN_REC,
    GENESIS_HASH,
    compute_entry_hash,
    verify_chain,
)


def _sample_entry(seq_no: int = 1, amount_paisa: int = 500_000_00) -> dict:
    return {
        "ledger_id": str(UUID("11111111-1111-4111-8111-111111111111")),
        "coop_id": str(UUID("22222222-2222-4222-8222-222222222222")),
        "seq_no": seq_no,
        "business_date": "2026-12-24",
        "entry_type": "DEPOSIT",
        "channel": "CASH",
        "member_id": str(UUID("33333333-3333-4333-8333-333333333333")),
        "amount_paisa": amount_paisa,
        "reverses_entry_id": None,
        "maker_user_id": str(UUID("44444444-4444-4444-8444-444444444444")),
        "checker_user_id": str(UUID("55555555-5555-4555-8555-555555555555")),
        "payload_json": {
            "receipt_no": "PATAN-2083-0001",
            "note": "पाटन सामुदायिक सहकारी नियमित बचत",
            "verified": True,
            "tags": ["regular", "monthly"],
        },
    }


def test_canonical_entry_has_exact_12_keys() -> None:
    entry = _sample_entry()
    canonical = build_canonical_entry(entry)
    assert tuple(canonical.keys()) == CANONICAL_ENTRY_KEYS
    assert len(canonical) == 12


def test_key_order_invariance_top_and_nested() -> None:
    e1 = _sample_entry()
    # Reverse both top-level keys and nested payload_json keys
    e2 = {k: e1[k] for k in reversed(list(e1.keys()))}
    e2["payload_json"] = {
        k: e1["payload_json"][k] for k in reversed(list(e1["payload_json"].keys()))
    }

    assert canonicalize_entry(e1) == canonicalize_entry(e2)
    assert compute_entry_hash(GENESIS_HASH, e1) == compute_entry_hash(GENESIS_HASH, e2)


def test_orm_object_and_dict_produce_identical_hash() -> None:
    @dataclass
    class FakeORMRow:
        ledger_id: UUID
        coop_id: UUID
        seq_no: int
        business_date: date
        entry_type: str
        channel: str
        member_id: UUID | None
        amount_paisa: int
        reverses_entry_id: UUID | None
        maker_user_id: UUID
        checker_user_id: UUID | None
        payload_json: dict

    d = _sample_entry()
    orm_obj = FakeORMRow(
        ledger_id=UUID(d["ledger_id"]),
        coop_id=UUID(d["coop_id"]),
        seq_no=d["seq_no"],
        business_date=date(2026, 12, 24),
        entry_type=d["entry_type"],
        channel=d["channel"],
        member_id=UUID(d["member_id"]),
        amount_paisa=d["amount_paisa"],
        reverses_entry_id=None,
        maker_user_id=UUID(d["maker_user_id"]),
        checker_user_id=UUID(d["checker_user_id"]),
        payload_json=d["payload_json"],
    )

    assert canonicalize_entry(d) == canonicalize_entry(orm_obj)
    assert compute_entry_hash(GENESIS_HASH, d) == compute_entry_hash(GENESIS_HASH, orm_obj)


@pytest.mark.parametrize(
    "bad_payload",
    [
        {"rate": 14.5},
        {"nested": {"amount": 100.0}},
        {"items": [1, 2, 3.14]},
        {"decimal_val": Decimal("100.00")},
    ],
)
def test_assert_no_floats_rejects_floats_and_decimals(bad_payload: dict) -> None:
    with pytest.raises(TypeError):
        assert_no_floats(bad_payload)

    entry = _sample_entry()
    entry["payload_json"] = bad_payload
    with pytest.raises(TypeError):
        compute_entry_hash(GENESIS_HASH, entry)


def test_safe_integer_bounds_enforced() -> None:
    assert_no_floats({"max_ok": MAX_SAFE_INT, "min_ok": -MAX_SAFE_INT, "flag": True})

    with pytest.raises(ValueError):
        assert_no_floats({"too_big": 1 << 53})

    with pytest.raises(ValueError):
        assert_no_floats({"too_small": -(1 << 53)})

    entry = _sample_entry()
    entry["amount_paisa"] = True  # bool must not be accepted as int paisa
    with pytest.raises(TypeError):
        compute_entry_hash(GENESIS_HASH, entry)


def test_hash_formula_matches_spec_exactly() -> None:
    entry = _sample_entry()
    canonical_dict = build_canonical_entry(entry)
    expected_bytes = (
        DOMAIN_REC
        + GENESIS_HASH.encode("ascii")
        + b"|"
        + rfc8785.dumps(canonical_dict)
    )
    expected_digest = hashlib.sha256(expected_bytes).hexdigest()

    assert compute_entry_hash(GENESIS_HASH, entry) == expected_digest


def test_single_paisa_tamper_changes_hash() -> None:
    e1 = _sample_entry(amount_paisa=500_000_00)
    e2 = _sample_entry(amount_paisa=500_000_01)
    assert compute_entry_hash(GENESIS_HASH, e1) != compute_entry_hash(GENESIS_HASH, e2)


def test_verify_chain_catches_naive_and_partial_tamper() -> None:
    chain = []
    prev = GENESIS_HASH
    for seq in range(1, 26):
        row = _sample_entry(seq_no=seq, amount_paisa=seq * 10_000)
        row["ledger_id"] = str(uuid4())
        row["prev_hash"] = prev
        row["entry_hash"] = compute_entry_hash(prev, row)
        prev = row["entry_hash"]
        chain.append(row)

    ok, failed_seq, reason = verify_chain(chain)
    assert (ok, failed_seq, reason) == (True, None, None)

    # Naive edit on seq_no=10 (stored entry_hash no longer matches payload)
    naive = [dict(r) for r in chain]
    naive[9]["amount_paisa"] += 100
    ok, failed_seq, _ = verify_chain(naive)
    assert ok is False
    assert failed_seq == 10

    # Recompute seq_no=10 hash only -> breaks seq_no=11 prev_hash link
    partial = [dict(r) for r in naive]
    partial[9]["entry_hash"] = compute_entry_hash(partial[9]["prev_hash"], partial[9])
    ok, failed_seq, _ = verify_chain(partial)
    assert ok is False
    assert failed_seq == 11