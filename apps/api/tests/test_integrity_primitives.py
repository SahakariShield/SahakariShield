from app.ledger.merkle import build_proof, verify_proof
from app.member.exposure import hamilton_allocate


def test_hamilton_allocation_conserves_every_paisa():
    allocation = hamilton_allocate(
        10,
        {"member-a": 1, "member-b": 1, "member-c": 1},
    )

    assert allocation == {"member-a": 4, "member-b": 3, "member-c": 3}
    assert sum(allocation.values()) == 10


def test_hamilton_allocation_handles_zero_weights():
    assert hamilton_allocate(125, {"member-a": 0, "member-b": 0}) == {
        "member-a": 0,
        "member-b": 0,
    }


def test_hamilton_allocation_rejects_negative_inputs():
    try:
        hamilton_allocate(10, {"member-a": -1})
    except ValueError as exc:
        assert "non-negative" in str(exc)
    else:
        raise AssertionError("Negative weights must be rejected")


def test_merkle_proofs_verify_for_odd_and_even_leaf_counts():
    for count in (1, 2, 3, 5, 8):
        hashes = [f"{index:064x}" for index in range(count)]
        for index, entry_hash in enumerate(hashes):
            proof = build_proof(hashes, index)
            assert verify_proof(entry_hash, proof)


def test_merkle_proof_rejects_tampered_leaf_and_invalid_index():
    hashes = [f"{index:064x}" for index in range(3)]
    proof = build_proof(hashes, 1)

    assert not verify_proof("f" * 64, proof)
    try:
        build_proof(hashes, 3)
    except ValueError as exc:
        assert "outside" in str(exc)
    else:
        raise AssertionError("Out-of-range proof index must be rejected")
