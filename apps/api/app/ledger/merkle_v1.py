"""Domain-separated Binary Merkle Tree with odd-node promotion.

FROZEN after TS-02 passes. Do not modify without full-team approval.
"""

from __future__ import annotations

import hashlib
import hmac
import re
from collections.abc import Mapping, Sequence
from typing import Literal, TypedDict

LEAF_PREFIX: bytes = b"\x00"
NODE_PREFIX: bytes = b"\x01"
_HEX64_RE = re.compile(r"^[0-9a-f]{64}$")


class ProofStep(TypedDict):
    position: Literal["left", "right"]
    hash: str


def _hex_to_digest_bytes(hex_str: str, *, field_name: str) -> bytes:
    if not isinstance(hex_str, str) or not _HEX64_RE.fullmatch(hex_str):
        raise ValueError(
            f"{field_name} must be a 64-character lowercase hex SHA-256 digest, got {hex_str!r}"
        )
    return bytes.fromhex(hex_str)


def leaf_hash(entry_hash_hex: str) -> str:
    """Compute domain-separated leaf digest: SHA256(0x00 || raw_entry_hash_bytes)."""
    raw = _hex_to_digest_bytes(entry_hash_hex, field_name="entry_hash_hex")
    return hashlib.sha256(LEAF_PREFIX + raw).hexdigest()


def node_hash(left_hex: str, right_hex: str) -> str:
    """Compute domain-separated internal node digest: SHA256(0x01 || left_bytes || right_bytes)."""
    left_raw = _hex_to_digest_bytes(left_hex, field_name="left_hex")
    right_raw = _hex_to_digest_bytes(right_hex, field_name="right_hex")
    return hashlib.sha256(NODE_PREFIX + left_raw + right_raw).hexdigest()


def merkle_root(entry_hashes: Sequence[str]) -> str:
    """Compute the binary Merkle root over ordered entry hashes using odd-node promotion.

    An unpaired trailing node at any level is promoted unchanged to the next level
    (never duplicated), preventing duplicate-leaf second-preimage malleability.
    """
    if not entry_hashes:
        raise ValueError("Cannot compute Merkle root of an empty list of entry hashes")

    level: list[str] = [leaf_hash(h) for h in entry_hashes]

    while len(level) > 1:
        next_level: list[str] = []
        n = len(level)
        for i in range(0, n, 2):
            if i + 1 < n:
                next_level.append(node_hash(level[i], level[i + 1]))
            else:
                # Odd-node promotion: carry unpaired node up without rehashing/duplicating
                next_level.append(level[i])
        level = next_level

    return level[0]


def merkle_proof(entry_hashes: Sequence[str], target_index: int) -> list[ProofStep]:
    """Generate an inclusion proof for `entry_hashes[target_index]`."""
    n_leaves = len(entry_hashes)
    if n_leaves == 0:
        raise ValueError("Cannot build Merkle proof for an empty list")
    if target_index < 0 or target_index >= n_leaves:
        raise IndexError(
            f"target_index {target_index} out of range for {n_leaves} leaves"
        )

    level: list[str] = [leaf_hash(h) for h in entry_hashes]
    idx = target_index
    proof: list[ProofStep] = []

    while len(level) > 1:
        n = len(level)
        if idx % 2 == 0:
            # Left child: record right sibling only if one exists (otherwise promoted)
            if idx + 1 < n:
                proof.append({"position": "right", "hash": level[idx + 1]})
        else:
            # Right child: left sibling always exists
            proof.append({"position": "left", "hash": level[idx - 1]})

        next_level: list[str] = []
        for i in range(0, n, 2):
            if i + 1 < n:
                next_level.append(node_hash(level[i], level[i + 1]))
            else:
                next_level.append(level[i])

        level = next_level
        idx //= 2

    return proof


def verify_proof(
    entry_hash_hex: str,
    proof: Sequence[Mapping[str, str]],
    expected_root_hex: str,
) -> bool:
    """Verify an inclusion proof against an expected Merkle root.

    Returns False (rather than raising) on malformed hex or invalid proof steps.
    """
    try:
        _hex_to_digest_bytes(expected_root_hex, field_name="expected_root_hex")
        current = leaf_hash(entry_hash_hex)
        for step in proof:
            pos = step.get("position")
            sibling = step.get("hash")
            if sibling is None:
                return False
            if pos == "left":
                current = node_hash(sibling, current)
            elif pos == "right":
                current = node_hash(current, sibling)
            else:
                return False
    except (ValueError, TypeError, AttributeError):
        return False

    return hmac.compare_digest(current, expected_root_hex)
