"""Regression tests for compatibility with the live receipt Merkle format."""

from app.ledger.anchor import merkle_root as anchor_merkle_root
from app.ledger.merkle import build_proof


def test_day_end_anchor_uses_the_same_merkle_root_as_receipt_proofs() -> None:
    hashes = [f"{index:064x}" for index in range(1, 8)]
    assert anchor_merkle_root(hashes) == build_proof(hashes, 0)["root"]
