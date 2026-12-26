from app.ledger.versioned_hash import (
    DOMAIN_LEDGER_ENTRY_V2,
    GENESIS_HASH,
    compute_expanded_hash,
)


def test_v2_hash_is_domain_separated_and_deterministic() -> None:
    material = {"ledger_id": "entry-1", "amount_paisa": 500, "prev_hash": None}
    expected = compute_expanded_hash(material)
    assert expected == compute_expanded_hash(dict(material))
    assert len(expected) == 64
    assert DOMAIN_LEDGER_ENTRY_V2.startswith(b"sahakarishield.v2:")


def test_v2_hash_commits_to_previous_entry() -> None:
    material = {"ledger_id": "entry-2", "amount_paisa": 500, "prev_hash": GENESIS_HASH}
    first = compute_expanded_hash(material)
    material["prev_hash"] = "1" * 64
    assert compute_expanded_hash(material) != first


def test_v2_hash_commits_to_extended_financial_metadata() -> None:
    material = {"ledger_id": "entry-3", "amount_paisa": 500, "prev_hash": None, "purpose": "deposit"}
    original = compute_expanded_hash(material)
    material["purpose"] = "loan repayment"
    assert compute_expanded_hash(material) != original
