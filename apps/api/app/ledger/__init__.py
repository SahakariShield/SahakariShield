"""SahakariShield Subsystem 1 — Cryptographic Ledger & Integrity Engine (FROZEN Module A)."""

from .canonical import (
    CANONICAL_ENTRY_KEYS,
    MAX_SAFE_INT,
    assert_no_floats,
    build_canonical_entry,
    canonical_dumps,
    canonicalize_entry,
)
from .hash_chain import (
    DOMAIN_REC,
    GENESIS_HASH,
    compute_entry_hash,
    verify_chain,
)
from .merkle import (
    LEAF_PREFIX,
    NODE_PREFIX,
    leaf_hash,
    merkle_proof,
    merkle_root,
    node_hash,
    verify_proof,
)

__all__ = [
    "CANONICAL_ENTRY_KEYS",
    "MAX_SAFE_INT",
    "assert_no_floats",
    "build_canonical_entry",
    "canonical_dumps",
    "canonicalize_entry",
    "DOMAIN_REC",
    "GENESIS_HASH",
    "compute_entry_hash",
    "verify_chain",
    "LEAF_PREFIX",
    "NODE_PREFIX",
    "leaf_hash",
    "node_hash",
    "merkle_root",
    "merkle_proof",
    "verify_proof",
]