"""Domain-separated SHA-256 hash chain for SahakariShield ledger entries.

FROZEN after TS-01 passes. Do not modify without full-team approval.
"""

from __future__ import annotations

import hashlib
import hmac
import re
from collections.abc import Mapping, Sequence
from typing import Any

from .canonical import canonicalize_entry

DOMAIN_REC: bytes = b"sahakarishield.v1:rec\x00"
GENESIS_HASH: str = "0" * 64
_SEPARATOR: bytes = b"|"
_HEX64_RE = re.compile(r"^[0-9a-f]{64}$")


def _validate_sha256_hex(value: str, *, field_name: str) -> bytes:
    if not isinstance(value, str) or not _HEX64_RE.fullmatch(value):
        raise ValueError(
            f"{field_name} must be a 64-character lowercase hex SHA-256 digest, got {value!r}"
        )
    return value.encode("ascii")


def compute_entry_hash(prev_hash: str, entry: Mapping[str, Any] | Any) -> str:
    """Compute the SHA-256 entry hash linking `entry` to `prev_hash`.

    Formula:
        SHA256(DOMAIN_REC || prev_hash_ascii || b"|" || JCS(canonical_entry))
    """
    prev_bytes = _validate_sha256_hex(prev_hash, field_name="prev_hash")
    canonical_bytes = canonicalize_entry(entry)

    hasher = hashlib.sha256()
    hasher.update(DOMAIN_REC)
    hasher.update(prev_bytes)
    hasher.update(_SEPARATOR)
    hasher.update(canonical_bytes)
    return hasher.hexdigest()


def verify_chain(
    entries: Sequence[Mapping[str, Any] | Any],
    *,
    initial_prev_hash: str = GENESIS_HASH,
    expected_start_seq: int = 1,
) -> tuple[bool, int | None, str | None]:
    """Verify sequence contiguity, prev_hash linkage, and recomputed entry_hash.

    Returns:
        (True, None, None) if every entry is valid.
        (False, failed_seq_no, error_reason) at the first detected violation.
    """
    expected_prev = initial_prev_hash
    expected_seq = expected_start_seq

    for entry in entries:
        seq_no = entry["seq_no"] if isinstance(entry, Mapping) else entry.seq_no
        prev_hash = entry["prev_hash"] if isinstance(entry, Mapping) else entry.prev_hash
        stored_hash = entry["entry_hash"] if isinstance(entry, Mapping) else entry.entry_hash

        if seq_no != expected_seq:
            return (
                False,
                seq_no,
                f"Non-contiguous seq_no: expected {expected_seq}, got {seq_no}",
            )

        if not isinstance(prev_hash, str) or not hmac.compare_digest(prev_hash, expected_prev):
            return (
                False,
                seq_no,
                f"Broken prev_hash link at seq_no={seq_no}: expected {expected_prev}, got {prev_hash}",
            )

        try:
            recomputed = compute_entry_hash(prev_hash, entry)
        except Exception as exc:
            return False, seq_no, f"Canonicalization/hash error at seq_no={seq_no}: {exc}"

        if not isinstance(stored_hash, str) or not hmac.compare_digest(stored_hash, recomputed):
            return (
                False,
                seq_no,
                f"Entry hash mismatch at seq_no={seq_no}: stored {stored_hash} != recomputed {recomputed}",
            )

        expected_prev = recomputed
        expected_seq += 1

    return True, None, None