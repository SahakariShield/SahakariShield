"""TS-02: Acceptance tests for domain-separated Binary Merkle Tree."""

from __future__ import annotations

import hashlib
import json
import time

import pytest

from app.ledger.merkle import (
    LEAF_PREFIX,
    NODE_PREFIX,
    leaf_hash,
    merkle_proof,
    merkle_root,
    node_hash,
    verify_proof,
)


def _fake_hashes(count: int) -> list[str]:
    return [hashlib.sha256(f"entry-{i}".encode()).hexdigest() for i in range(count)]


def test_empty_raises_value_error() -> None:
    with pytest.raises(ValueError):
        merkle_root([])
    with pytest.raises(ValueError):
        merkle_proof([], 0)


def test_domain_separation_prefixes() -> None:
    h0, h1 = _fake_hashes(2)
    expected_leaf = hashlib.sha256(LEAF_PREFIX + bytes.fromhex(h0)).hexdigest()
    expected_node = hashlib.sha256(
        NODE_PREFIX + bytes.fromhex(h0) + bytes.fromhex(h1)
    ).hexdigest()

    assert leaf_hash(h0) == expected_leaf
    assert node_hash(h0, h1) == expected_node
    assert leaf_hash(h0) != hashlib.sha256(bytes.fromhex(h0)).hexdigest()


def test_single_leaf_tree() -> None:
    h0 = _fake_hashes(1)[0]
    root = merkle_root([h0])
    proof = merkle_proof([h0], 0)

    assert root == leaf_hash(h0)
    assert proof == []
    assert verify_proof(h0, proof, root) is True


def test_odd_node_promotion_prevents_duplicate_leaf_malleability() -> None:
    h0, h1, h2 = _fake_hashes(3)
    # Manual odd-node promotion calculation:
    # Level 0: [L0, L1, L2]
    # Level 1: [node(L0, L1), L2]
    # Level 2: [node(node(L0, L1), L2)]
    l0, l1, l2 = leaf_hash(h0), leaf_hash(h1), leaf_hash(h2)
    expected_root = node_hash(node_hash(l0, l1), l2)

    assert merkle_root([h0, h1, h2]) == expected_root
    # Must NOT equal the duplicated-last-leaf tree [h0, h1, h2, h2]
    assert merkle_root([h0, h1, h2]) != merkle_root([h0, h1, h2, h2])


@pytest.mark.parametrize("n", [1, 2, 3, 4, 5, 7, 8, 9, 15, 16, 17, 64, 100])
def test_all_indices_generate_valid_proofs(n: int) -> None:
    hashes = _fake_hashes(n)
    root = merkle_root(hashes)

    for idx, entry_h in enumerate(hashes):
        proof = merkle_proof(hashes, idx)
        assert verify_proof(entry_h, proof, root) is True


def test_tampered_proofs_and_entries_fail_verification() -> None:
    hashes = _fake_hashes(11)
    root = merkle_root(hashes)
    proof = merkle_proof(hashes, 5)

    # 1. Wrong entry hash
    assert verify_proof(hashes[6], proof, root) is False

    # 2. Mutated sibling hash
    bad_sibling = [dict(step) for step in proof]
    flipped = "0" if bad_sibling[0]["hash"][0] != "0" else "1"
    bad_sibling[0]["hash"] = flipped + bad_sibling[0]["hash"][1:]
    assert verify_proof(hashes[5], bad_sibling, root) is False

    # 3. Flipped left/right position
    bad_pos = [dict(step) for step in proof]
    bad_pos[0]["position"] = "left" if bad_pos[0]["position"] == "right" else "right"
    assert verify_proof(hashes[5], bad_pos, root) is False

    # 4. Truncated proof
    assert verify_proof(hashes[5], proof[:-1], root) is False

    # 5. Malformed hex / invalid position return False cleanly
    assert verify_proof("not-hex", proof, root) is False
    assert verify_proof(hashes[5], [{"position": "middle", "hash": hashes[0]}], root) is False


def test_500_leaf_daily_batch_proof_size_and_speed() -> None:
    hashes = _fake_hashes(500)

    t0 = time.perf_counter()
    root = merkle_root(hashes)
    build_ms = (time.perf_counter() - t0) * 1000

    proof = merkle_proof(hashes, 250)
    assert len(proof) <= 9  # ceil(log2(500)) == 9

    t1 = time.perf_counter()
    valid = verify_proof(hashes[250], proof, root)
    verify_ms = (time.perf_counter() - t1) * 1000

    proof_json_bytes = len(json.dumps(proof, separators=(",", ":")).encode("utf-8"))
    assert valid is True
    assert proof_json_bytes < 1024  # ~860-890 B compact offline receipt
    assert build_ms < 100.0
    assert verify_ms < 5.0