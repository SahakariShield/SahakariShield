"""Reproducible, local micro-benchmarks for cryptographic ledger verification."""

from time import perf_counter

from app.ledger.anchor import DEFAULT_CHECKPOINT_PUBKEY_PATH
from app.ledger.verify import verify_anchor_in_memory
from test_anchor_verify import _build_chain_and_anchor


def test_daily_anchor_verification_200_entries_benchmark() -> None:
    _coop_id, entries, anchor = _build_chain_and_anchor(200)
    hashes = [entry["entry_hash"] for entry in entries]

    # Warm the public-key cache so the timed section measures verification.
    assert verify_anchor_in_memory(
        anchor=anchor, day_entry_hashes=hashes,
        public_key_path=DEFAULT_CHECKPOINT_PUBKEY_PATH,
    ).ok

    started = perf_counter()
    result = verify_anchor_in_memory(
        anchor=anchor, day_entry_hashes=hashes,
        public_key_path=DEFAULT_CHECKPOINT_PUBKEY_PATH,
    )
    elapsed_ms = (perf_counter() - started) * 1_000

    assert result.ok is True
    assert 0.0 <= elapsed_ms < 1_000.0
    print(f"BENCHMARK anchor_verify_200_entries_ms={elapsed_ms:.3f}")
