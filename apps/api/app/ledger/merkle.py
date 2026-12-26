"""Merkle inclusion proofs for ledger hashes."""
import hashlib


def _leaf(entry_hash: str) -> bytes:
    return hashlib.sha256(b"\x00" + bytes.fromhex(entry_hash)).digest()


def _parent(left: bytes, right: bytes) -> bytes:
    return hashlib.sha256(b"\x01" + left + right).digest()


def build_proof(entry_hashes: list[str], index: int) -> dict[str, object]:
    if not entry_hashes or index < 0 or index >= len(entry_hashes):
        raise ValueError("Merkle proof index is outside the leaf set")
    level = [_leaf(value) for value in entry_hashes]
    path: list[dict[str, str]] = []
    cursor = index
    while len(level) > 1:
        sibling = cursor ^ 1
        if sibling >= len(level):
            sibling = cursor
        path.append(
            {
                "position": "left" if sibling < cursor else "right",
                "hash": level[sibling].hex(),
            }
        )
        level = [
            _parent(level[offset], level[offset + 1] if offset + 1 < len(level) else level[offset])
            for offset in range(0, len(level), 2)
        ]
        cursor //= 2
    return {"root": level[0].hex(), "path": path}


def verify_proof(entry_hash: str, proof: dict[str, object]) -> bool:
    value = _leaf(entry_hash)
    path = proof.get("path")
    if not isinstance(path, list):
        return False
    try:
        for item in path:
            if not isinstance(item, dict) or item.get("position") not in {"left", "right"}:
                return False
            sibling = bytes.fromhex(str(item["hash"]))
            value = _parent(sibling, value) if item["position"] == "left" else _parent(value, sibling)
        return value.hex() == proof.get("root")
    except (KeyError, ValueError, TypeError):
        return False
