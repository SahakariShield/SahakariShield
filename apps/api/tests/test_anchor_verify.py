"""TS-07 & Benchmark B1 â€” End-to-end anchor & tamper verification tests (Module D / T12)."""

from __future__ import annotations

import base64
import time
from datetime import date
from uuid import uuid4

from app.ledger.anchor import (
    DEFAULT_CHECKPOINT_PRIVKEY_PATH,
    DEFAULT_CHECKPOINT_PUBKEY_PATH,
    PROVIDER_LOCAL_DEV_KEY,
    build_anchor_message,
    load_ed25519_private_key,
    sign_ed25519,
)
from app.ledger.canonical import build_canonical_entry
from app.ledger.hash_chain import GENESIS_HASH, compute_entry_hash
from app.ledger.merkle_v1 import merkle_root
from app.ledger.verify import verify_anchor_in_memory, verify_ledger_records_in_memory


def _build_chain_and_anchor(count: int = 20):
    coop_id = uuid4()
    batch_date = date(2026, 12, 22)
    entries = []
    prev_hash = GENESIS_HASH

    for seq in range(1, count + 1):
        row = {
            "ledger_id": uuid4(),
            "coop_id": coop_id,
            "seq_no": seq,
            "business_date": batch_date,
            "entry_type": "DEPOSIT",
            "channel": "BANK_TRANSFER",
            "member_id": uuid4(),
            "amount_paisa": 100_000 * seq,
            "reverses_entry_id": None,
            "maker_user_id": uuid4(),
            "checker_user_id": uuid4(),
            "payload_json": {"ref": f"TX-{seq}"},
        }
        canonical = build_canonical_entry(row)
        entry_hash = compute_entry_hash(prev_hash, canonical)
        row["prev_hash"] = prev_hash
        row["entry_hash"] = entry_hash
        entries.append(row)
        prev_hash = entry_hash

    hashes = [e["entry_hash"] for e in entries]
    root_hex = merkle_root(hashes)
    msg = build_anchor_message(
        coop_id=coop_id,
        batch_date=batch_date,
        from_seq=1,
        to_seq=count,
        entry_count=count,
        merkle_root_hex=root_hex,
    )
    priv = load_ed25519_private_key(DEFAULT_CHECKPOINT_PRIVKEY_PATH)
    sig_b64 = base64.b64encode(sign_ed25519(priv, msg)).decode("ascii")

    anchor = {
        "anchor_id": uuid4(),
        "coop_id": coop_id,
        "batch_date": batch_date,
        "from_seq": 1,
        "to_seq": count,
        "entry_count": count,
        "merkle_root_hex": root_hex,
        "anchor_provider": PROVIDER_LOCAL_DEV_KEY,
        "ed25519_sig_b64": sig_b64,
        "tsa_token_der": None,
    }
    return coop_id, entries, anchor


def test_clean_ledger_and_anchor_passes() -> None:
    coop_id, entries, anchor = _build_chain_and_anchor(15)
    report = verify_ledger_records_in_memory(
        coop_id=coop_id,
        entries=entries,
        anchors=[anchor],
        public_key_path=DEFAULT_CHECKPOINT_PUBKEY_PATH,
    )
    assert report.ok is True
    assert report.chain_ok is True
    assert report.anchors_ok is True
    assert report.entries_checked == 15
    assert report.anchors_checked == 1
    assert report.first_broken_seq is None


def test_naive_tamper_pinpoints_exact_seq_no() -> None:
    coop_id, entries, anchor = _build_chain_and_anchor(15)
    # Tamper row #7 without recomputing hashes
    entries[6]["amount_paisa"] = 999_999_999

    report = verify_ledger_records_in_memory(
        coop_id=coop_id,
        entries=entries,
        anchors=[anchor],
        public_key_path=DEFAULT_CHECKPOINT_PUBKEY_PATH,
    )
    assert report.ok is False
    assert report.chain_ok is False
    assert report.first_broken_seq == 7
    assert any(f.kind == "ENTRY_HASH_MISMATCH" and f.seq_no == 7 for f in report.failures)


def test_cover_up_rewrite_caught_by_daily_anchor() -> None:
    coop_id, entries, anchor = _build_chain_and_anchor(15)
    # Rogue DBA edits row #5 AND recomputes every downstream hash
    entries[4]["amount_paisa"] = 555_555_555
    prev = entries[4]["prev_hash"]
    for i in range(4, len(entries)):
        entries[i]["prev_hash"] = prev
        new_h = compute_entry_hash(prev, build_canonical_entry(entries[i]))
        entries[i]["entry_hash"] = new_h
        prev = new_h

    report = verify_ledger_records_in_memory(
        coop_id=coop_id,
        entries=entries,
        anchors=[anchor],
        public_key_path=DEFAULT_CHECKPOINT_PUBKEY_PATH,
    )
    assert report.ok is False
    assert report.chain_ok is True  # chain looks intact!
    assert report.anchors_ok is False  # caught by daily Merkle anchor!
    assert report.first_broken_batch_date == date(2026, 12, 22)
    assert any(f.kind == "ANCHOR_ROOT_MISMATCH" for f in report.failures)


def test_benchmark_b1_single_day_verify_under_100ms() -> None:
    _, entries, anchor = _build_chain_and_anchor(200)
    hashes = [e["entry_hash"] for e in entries]

    # Warm up cached public key load from disk
    verify_anchor_in_memory(
        anchor=anchor,
        day_entry_hashes=hashes,
        public_key_path=DEFAULT_CHECKPOINT_PUBKEY_PATH,
    )

    t0 = time.perf_counter()
    res = verify_anchor_in_memory(
        anchor=anchor,
        day_entry_hashes=hashes,
        public_key_path=DEFAULT_CHECKPOINT_PUBKEY_PATH,
    )
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    assert res.ok is True
    assert elapsed_ms < 100.0, f"Single-day verification took {elapsed_ms:.3f} ms (budget < 100 ms)"
