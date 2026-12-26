"""SahakariShield Subsystem 1 â€” Full Ledger & Anchor Verifier (Module D / T12).

Walks `ledger_entries` in strict `seq_no` order for a cooperative, recomputes every
SHA-256 chain link from scratch using FROZEN Module A primitives, and independently
recomputes every `merkle_anchors` batch root (never trusting stored `merkle_root_hex`).
Verifies each anchor's pinned Ed25519 signature and, when `anchor_provider == 'RFC3161_TSA'`,
verifies the DER RFC 3161 token (RSA or ECDSA) against the pinned FreeTSA certificate.

Honest claim boundary:
  - A `naive` DBA edit breaks the hash chain and pinpoints the exact `seq_no`.
  - A `cover_up` rewrite (recomputing all downstream hashes) is caught by the daily
    anchor mismatch, pinpointing the affected `batch_date` and `[from_seq..to_seq]` range.
  - `LOCAL_DEV_KEY` anchors prove integrity against the local key only and are weaker
    than external `RFC3161_TSA` witness proofs.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal
from uuid import UUID

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from .anchor import (
    DEFAULT_CHECKPOINT_PUBKEY_PATH,
    DEFAULT_KEYS_DIR,
    PROVIDER_RFC3161_TSA,
    build_anchor_message,
    load_ed25519_public_key,
    verify_ed25519,
)
from .canonical import build_canonical_entry
from .hash_chain import GENESIS_HASH, compute_entry_hash
from .merkle_v1 import merkle_root

DEFAULT_FREETSA_TSA_CERT_PATH = DEFAULT_KEYS_DIR / "freetsa_tsa.crt"
DEFAULT_FREETSA_CACERT_PATH = DEFAULT_KEYS_DIR / "freetsa_cacert.pem"
_DEFAULT_PUBKEY_STR = str(DEFAULT_CHECKPOINT_PUBKEY_PATH)

FailureKind = Literal[
    "SEQ_GAP",
    "PREV_HASH_MISMATCH",
    "ENTRY_HASH_MISMATCH",
    "ANCHOR_RANGE_EMPTY",
    "ANCHOR_COUNT_MISMATCH",
    "ANCHOR_ROOT_MISMATCH",
    "ANCHOR_ED25519_INVALID",
    "ANCHOR_TSA_MISSING",
    "ANCHOR_TSA_INVALID",
    "ANCHOR_CERT_MISSING",
]


@dataclass(frozen=True, slots=True)
class VerificationFailure:
    kind: FailureKind
    message: str
    seq_no: int | None = None
    batch_date: date | None = None
    from_seq: int | None = None
    to_seq: int | None = None
    expected: str | None = None
    actual: str | None = None


@dataclass(frozen=True, slots=True)
class AnchorVerificationResult:
    anchor_id: UUID
    batch_date: date
    from_seq: int
    to_seq: int
    entry_count: int
    anchor_provider: str
    ok: bool
    recomputed_root_hex: str
    stored_root_hex: str
    ed25519_valid: bool
    tsa_valid: bool | None  # None for LOCAL_DEV_KEY
    failures: tuple[VerificationFailure, ...] = ()


@dataclass(frozen=True, slots=True)
class LedgerVerificationReport:
    coop_id: UUID
    ok: bool
    entries_checked: int
    anchors_checked: int
    chain_ok: bool
    anchors_ok: bool
    elapsed_ms: float
    first_broken_seq: int | None = None
    first_broken_batch_date: date | None = None
    failures: tuple[VerificationFailure, ...] = ()
    anchor_results: tuple[AnchorVerificationResult, ...] = ()
    warnings: tuple[str, ...] = field(default_factory=tuple)


# ---------------------------------------------------------------------------
# Cached Key / Cert Loaders & ECDSA-Safe RFC 3161 Token Verifier
# ---------------------------------------------------------------------------


@lru_cache(maxsize=8)
def _load_cached_public_key(key_path_str: str) -> Ed25519PublicKey:
    return load_ed25519_public_key(key_path_str)


@lru_cache(maxsize=8)
def _load_cached_cert_bytes(cert_path_str: str) -> bytes:
    return Path(cert_path_str).read_bytes()


def _resolve_tsa_cert_path(explicit: Path | str | None = None) -> Path | None:
    if explicit is not None:
        p = Path(explicit)
        return p if p.exists() else None
    env_val = os.getenv("SAHAKARI_FREETSA_CACERT_PATH")
    if env_val:
        p = Path(env_val)
        return p if p.exists() else None
    if DEFAULT_FREETSA_TSA_CERT_PATH.exists():
        return DEFAULT_FREETSA_TSA_CERT_PATH
    if DEFAULT_FREETSA_CACERT_PATH.exists():
        return DEFAULT_FREETSA_CACERT_PATH
    return None


def _verify_tsa_token(token_der: bytes, cert_bytes: bytes, message: bytes) -> None:
    """Verify an RFC 3161 DER token against a pinned RSA or ECDSA TSA certificate."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
    from pyasn1.codec.der import decoder as der_decoder
    from pyasn1.codec.der import encoder as der_encoder
    from pyasn1.type import univ
    from pyasn1_modules import rfc3161, rfc5652

    content_info, _ = der_decoder.decode(token_der, asn1Spec=rfc5652.ContentInfo())
    signed_data, _ = der_decoder.decode(
        bytes(content_info["content"]), asn1Spec=rfc5652.SignedData()
    )

    raw_econtent = bytes(signed_data["encapContentInfo"]["eContent"])
    if raw_econtent and raw_econtent[0] == 0x04:
        tst_info_bytes = bytes(
            der_decoder.decode(raw_econtent, asn1Spec=univ.OctetString())[0]
        )
    else:
        tst_info_bytes = raw_econtent

    tst_info, _ = der_decoder.decode(tst_info_bytes, asn1Spec=rfc3161.TSTInfo())

    # 1. Verify messageImprint matches SHA-256(anchor_message)
    expected_digest = hashlib.sha256(message).digest()
    token_digest = bytes(tst_info["messageImprint"]["hashedMessage"])
    if not hmac.compare_digest(token_digest, expected_digest):
        raise ValueError("TSA token messageImprint does not match anchor_message SHA-256")

    # 2. Verify CMS SignerInfo signature against pinned TSA cert
    signer_info = signed_data["signerInfos"][0]
    signature = bytes(signer_info["signature"])
    signed_attrs = signer_info["signedAttrs"]

    if signed_attrs.hasValue():
        attrs_der = bytearray(der_encoder.encode(signed_attrs))
        attrs_der[0] = 0x31
        signed_bytes = bytes(attrs_der)
    else:
        signed_bytes = tst_info_bytes

    cert = x509.load_pem_x509_certificate(cert_bytes)
    pub = cert.public_key()
    digest_oid = str(signer_info["digestAlgorithm"]["algorithm"])
    hash_alg = {
        "2.16.840.1.101.3.4.2.1": hashes.SHA256(),
        "2.16.840.1.101.3.4.2.2": hashes.SHA384(),
        "2.16.840.1.101.3.4.2.3": hashes.SHA512(),
    }.get(digest_oid, hashes.SHA256())

    if isinstance(pub, ec.EllipticCurvePublicKey):
        pub.verify(signature, signed_bytes, ec.ECDSA(hash_alg))
    elif isinstance(pub, rsa.RSAPublicKey):
        pub.verify(signature, signed_bytes, padding.PKCS1v15(), hash_alg)
    else:
        raise TypeError(f"Unsupported TSA public key type: {type(pub).__name__}")


def _row_to_canonical_entry(row: Mapping[str, Any]) -> dict[str, Any]:
    """Convert a `ledger_entries` DB row or mapping into the frozen 12-key canonical dict."""
    return build_canonical_entry(row)


# ---------------------------------------------------------------------------
# Pure In-Memory Verifiers (Fast Path for TS-07 & Benchmark B1)
# ---------------------------------------------------------------------------


def verify_anchor_in_memory(
    *,
    anchor: Mapping[str, Any],
    day_entry_hashes: Sequence[str],
    public_key_path: Path | str | None = None,
    tsa_cert_path: Path | str | None = None,
) -> AnchorVerificationResult:
    """Independently verify one daily Merkle anchor in memory (no DB I/O)."""
    raw_anchor_id = anchor["anchor_id"]
    anchor_id = raw_anchor_id if isinstance(raw_anchor_id, UUID) else UUID(str(raw_anchor_id))
    raw_coop_id = anchor["coop_id"]
    coop_id = raw_coop_id if isinstance(raw_coop_id, UUID) else UUID(str(raw_coop_id))
    raw_bdate = anchor["batch_date"]
    batch_date = raw_bdate if isinstance(raw_bdate, date) else date.fromisoformat(str(raw_bdate))
    from_seq = int(anchor["from_seq"])
    to_seq = int(anchor["to_seq"])
    expected_count = int(anchor["entry_count"])
    stored_root = str(anchor["merkle_root_hex"])
    provider = str(anchor["anchor_provider"])
    sig_b64 = str(anchor["ed25519_sig_b64"])
    tsa_token_der: bytes | None = anchor.get("tsa_token_der")

    failures: list[VerificationFailure] = []

    if not day_entry_hashes:
        failures.append(
            VerificationFailure(
                kind="ANCHOR_RANGE_EMPTY",
                message=f"No ledger entries found for anchored day {batch_date.isoformat()} ({from_seq}..{to_seq}).",
                batch_date=batch_date,
                from_seq=from_seq,
                to_seq=to_seq,
            )
        )
        return AnchorVerificationResult(
            anchor_id=anchor_id,
            batch_date=batch_date,
            from_seq=from_seq,
            to_seq=to_seq,
            entry_count=expected_count,
            anchor_provider=provider,
            ok=False,
            recomputed_root_hex="",
            stored_root_hex=stored_root,
            ed25519_valid=False,
            tsa_valid=None if provider != PROVIDER_RFC3161_TSA else False,
            failures=tuple(failures),
        )

    actual_count = len(day_entry_hashes)
    if actual_count != expected_count:
        failures.append(
            VerificationFailure(
                kind="ANCHOR_COUNT_MISMATCH",
                message=(
                    f"Day {batch_date.isoformat()} entry count mismatch: "
                    f"expected {expected_count}, found {actual_count}."
                ),
                batch_date=batch_date,
                from_seq=from_seq,
                to_seq=to_seq,
                expected=str(expected_count),
                actual=str(actual_count),
            )
        )

    recomputed_root = merkle_root(day_entry_hashes)
    if recomputed_root != stored_root:
        failures.append(
            VerificationFailure(
                kind="ANCHOR_ROOT_MISMATCH",
                message=(
                    f"Tamper detected on {batch_date.isoformat()} "
                    f"(seq {from_seq}..{to_seq}): recomputed Merkle root does not match anchor."
                ),
                batch_date=batch_date,
                from_seq=from_seq,
                to_seq=to_seq,
                expected=stored_root,
                actual=recomputed_root,
            )
        )

    # Verify Ed25519 signature over the canonical message built with RECOMPUTED root
    anchor_msg = build_anchor_message(
        coop_id=coop_id,
        batch_date=batch_date,
        from_seq=from_seq,
        to_seq=to_seq,
        entry_count=actual_count,
        merkle_root_hex=recomputed_root,
    )
    key_str = _DEFAULT_PUBKEY_STR if public_key_path is None else str(public_key_path)
    pub_key = _load_cached_public_key(key_str)
    try:
        sig_bytes = base64.b64decode(sig_b64, validate=True)
        ed25519_valid = verify_ed25519(pub_key, anchor_msg, sig_bytes)
    except Exception:
        ed25519_valid = False

    if not ed25519_valid:
        failures.append(
            VerificationFailure(
                kind="ANCHOR_ED25519_INVALID",
                message=f"Ed25519 signature invalid for anchor on {batch_date.isoformat()} (seq {from_seq}..{to_seq}).",
                batch_date=batch_date,
                from_seq=from_seq,
                to_seq=to_seq,
            )
        )

    # Verify external RFC 3161 TSA proof when provider is RFC3161_TSA
    tsa_valid: bool | None = None
    if provider == PROVIDER_RFC3161_TSA:
        if not tsa_token_der:
            tsa_valid = False
            failures.append(
                VerificationFailure(
                    kind="ANCHOR_TSA_MISSING",
                    message=f"Missing RFC 3161 DER token for {batch_date.isoformat()}.",
                    batch_date=batch_date,
                    from_seq=from_seq,
                    to_seq=to_seq,
                )
            )
        else:
            cert_file = _resolve_tsa_cert_path(tsa_cert_path)
            if cert_file is None:
                tsa_valid = False
                failures.append(
                    VerificationFailure(
                        kind="ANCHOR_CERT_MISSING",
                        message="Pinned FreeTSA certificate not found for RFC 3161 verification.",
                        batch_date=batch_date,
                        from_seq=from_seq,
                        to_seq=to_seq,
                    )
                )
            else:
                try:
                    cert_bytes = _load_cached_cert_bytes(str(cert_file))
                    _verify_tsa_token(tsa_token_der, cert_bytes, anchor_msg)
                    tsa_valid = True
                except Exception as exc:
                    tsa_valid = False
                    failures.append(
                        VerificationFailure(
                            kind="ANCHOR_TSA_INVALID",
                            message=(
                                f"RFC 3161 TSA verification failed for {batch_date.isoformat()} "
                                f"({type(exc).__name__}: {exc})."
                            ),
                            batch_date=batch_date,
                            from_seq=from_seq,
                            to_seq=to_seq,
                        )
                    )

    return AnchorVerificationResult(
        anchor_id=anchor_id,
        batch_date=batch_date,
        from_seq=from_seq,
        to_seq=to_seq,
        entry_count=expected_count,
        anchor_provider=provider,
        ok=len(failures) == 0,
        recomputed_root_hex=recomputed_root,
        stored_root_hex=stored_root,
        ed25519_valid=ed25519_valid,
        tsa_valid=tsa_valid,
        failures=tuple(failures),
    )


def verify_ledger_records_in_memory(
    *,
    coop_id: UUID,
    entries: Sequence[Mapping[str, Any]],
    anchors: Sequence[Mapping[str, Any]],
    public_key_path: Path | str | None = None,
    tsa_cert_path: Path | str | None = None,
) -> LedgerVerificationReport:
    """Verify hash chain + all daily Merkle anchors completely in memory."""
    t0 = time.perf_counter()
    failures: list[VerificationFailure] = []
    warnings: list[str] = []

    expected_prev = GENESIS_HASH
    expected_seq = 1
    first_broken_seq: int | None = None
    first_broken_date: date | None = None
    chain_ok = True

    hashes_by_seq: dict[int, str] = {}

    for row in entries:
        seq_no = int(row["seq_no"])
        stored_prev = str(row["prev_hash"])
        stored_hash = str(row["entry_hash"])
        raw_bdate = row["business_date"]
        bdate = raw_bdate if isinstance(raw_bdate, date) else date.fromisoformat(str(raw_bdate))

        if seq_no != expected_seq:
            chain_ok = False
            if first_broken_seq is None:
                first_broken_seq = seq_no
                first_broken_date = bdate
            failures.append(
                VerificationFailure(
                    kind="SEQ_GAP",
                    message=f"Sequence discontinuity: expected seq_no={expected_seq}, got {seq_no}.",
                    seq_no=seq_no,
                    batch_date=bdate,
                    expected=str(expected_seq),
                    actual=str(seq_no),
                )
            )

        if stored_prev != expected_prev:
            chain_ok = False
            if first_broken_seq is None:
                first_broken_seq = seq_no
                first_broken_date = bdate
            failures.append(
                VerificationFailure(
                    kind="PREV_HASH_MISMATCH",
                    message=f"Broken chain link at seq_no={seq_no}: prev_hash does not match prior entry.",
                    seq_no=seq_no,
                    batch_date=bdate,
                    expected=expected_prev,
                    actual=stored_prev,
                )
            )

        try:
            canonical_entry = _row_to_canonical_entry(row)
            recomputed_hash = compute_entry_hash(stored_prev, canonical_entry)
        except Exception as exc:
            chain_ok = False
            if first_broken_seq is None:
                first_broken_seq = seq_no
                first_broken_date = bdate
            failures.append(
                VerificationFailure(
                    kind="ENTRY_HASH_MISMATCH",
                    message=f"Canonicalization/hash error at seq_no={seq_no}: {exc}",
                    seq_no=seq_no,
                    batch_date=bdate,
                    expected=stored_hash,
                    actual="<invalid>",
                )
            )
            recomputed_hash = ""

        if recomputed_hash and recomputed_hash != stored_hash:
            chain_ok = False
            if first_broken_seq is None:
                first_broken_seq = seq_no
                first_broken_date = bdate
            failures.append(
                VerificationFailure(
                    kind="ENTRY_HASH_MISMATCH",
                    message=f"Payload tampered at seq_no={seq_no}: recomputed entry_hash differs.",
                    seq_no=seq_no,
                    batch_date=bdate,
                    expected=stored_hash,
                    actual=recomputed_hash,
                )
            )

        hashes_by_seq[seq_no] = stored_hash
        expected_prev = stored_hash
        expected_seq = seq_no + 1

    anchor_results: list[AnchorVerificationResult] = []
    anchors_ok = True
    for anchor in anchors:
        from_seq = int(anchor["from_seq"])
        to_seq = int(anchor["to_seq"])
        day_hashes = [hashes_by_seq[s] for s in range(from_seq, to_seq + 1) if s in hashes_by_seq]
        res = verify_anchor_in_memory(
            anchor=anchor,
            day_entry_hashes=day_hashes,
            public_key_path=public_key_path,
            tsa_cert_path=tsa_cert_path,
        )
        anchor_results.append(res)
        if res.anchor_provider != PROVIDER_RFC3161_TSA:
            warnings.append(
                f"Anchor for {res.batch_date.isoformat()} uses LOCAL_DEV_KEY (weaker than RFC3161_TSA)."
            )
        if not res.ok:
            anchors_ok = False
            failures.extend(res.failures)
            if first_broken_date is None:
                first_broken_date = res.batch_date

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return LedgerVerificationReport(
        coop_id=coop_id,
        ok=chain_ok and anchors_ok,
        entries_checked=len(entries),
        anchors_checked=len(anchors),
        chain_ok=chain_ok,
        anchors_ok=anchors_ok,
        elapsed_ms=round(elapsed_ms, 3),
        first_broken_seq=first_broken_seq,
        first_broken_batch_date=first_broken_date,
        failures=tuple(failures),
        anchor_results=tuple(anchor_results),
        warnings=tuple(warnings),
    )


# ---------------------------------------------------------------------------
# Async DB-Backed Verifier
# ---------------------------------------------------------------------------


async def verify_cooperative_ledger(
    session: AsyncSession,
    coop_id: UUID,
    *,
    public_key_path: Path | str | None = None,
    tsa_cert_path: Path | str | None = None,
) -> LedgerVerificationReport:
    """Read-only full verification of one cooperative's ledger chain and Merkle anchors."""
    await session.execute(
        text("SELECT set_config('app.current_tenant_id', :coop_id, true)"),
        {"coop_id": str(coop_id)},
    )

    entry_rows = (
        await session.execute(
            text(
                "SELECT ledger_id, coop_id, seq_no, business_date, entry_type, channel, "
                "       member_id, amount_paisa, reverses_entry_id, maker_user_id, "
                "       checker_user_id, payload_json, prev_hash, entry_hash, created_at "
                "FROM ledger_entries "
                "WHERE coop_id = :coop_id "
                "ORDER BY seq_no ASC"
            ),
            {"coop_id": coop_id},
        )
    ).mappings().all()

    anchor_rows = (
        await session.execute(
            text(
                "SELECT anchor_id, coop_id, batch_date, from_seq, to_seq, entry_count, "
                "       merkle_root_hex, anchor_provider, ed25519_sig_b64, tsa_token_der, "
                "       tsa_url, closed_by_user_id, anchored_at "
                "FROM merkle_anchors "
                "WHERE coop_id = :coop_id "
                "ORDER BY batch_date ASC"
            ),
            {"coop_id": coop_id},
        )
    ).mappings().all()

    return verify_ledger_records_in_memory(
        coop_id=coop_id,
        entries=entry_rows,
        anchors=anchor_rows,
        public_key_path=public_key_path,
        tsa_cert_path=tsa_cert_path,
    )
