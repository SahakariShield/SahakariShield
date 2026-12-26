"""Versioned hash contract for expanded SahakariShield ledger records.

`legacy-v1` is the pre-versioning RFC 8785 hash already persisted in production.
`v2-expanded` adds domain separation while retaining every existing financial metadata
field in the canonical material. Never rewrite historical entry hashes in place.
"""

from __future__ import annotations

import hashlib
from typing import Any

import rfc8785

HASH_VERSION_LEGACY = "legacy-v1"
HASH_VERSION_V2 = "v2-expanded"
GENESIS_HASH = "0" * 64
DOMAIN_LEDGER_ENTRY_V2 = b"sahakarishield.v2:ledger-entry\x00"


def compute_expanded_hash(material: dict[str, Any]) -> str:
    """Hash the complete expanded ledger material with a versioned domain prefix."""
    previous = material.get("prev_hash") or GENESIS_HASH
    if not isinstance(previous, str) or len(previous) != 64:
        raise ValueError("prev_hash must be a 64-character SHA-256 hex digest")
    try:
        bytes.fromhex(previous)
    except ValueError as exc:
        raise ValueError("prev_hash must be hexadecimal") from exc
    return hashlib.sha256(
        DOMAIN_LEDGER_ENTRY_V2 + previous.encode("ascii") + b"|" + rfc8785.dumps(material)
    ).hexdigest()
