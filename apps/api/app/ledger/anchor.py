"""SahakariShield Subsystem 1 â€” Daily Merkle Anchor & External Witness (Module C / T11).

Implements the Niural Pay cryptographic verification pattern:
  1. Acquire per-cooperative `pg_advisory_xact_lock` (same lock key as `append_entry`)
     under `READ COMMITTED` + PostgreSQL RLS tenant context.
  2. Compute the daily binary Merkle root via FROZEN `merkle.py`.
  3. Build domain-separated RFC 8785 `anchor_message` and sign with Ed25519.
  4. Request an external RFC 3161 timestamp from FreeTSA (5s timeout); if unreachable,
     missing cert, or disabled for historic seed days, degrade gracefully to
     `LOCAL_DEV_KEY` with an explicit fallback reason.
  5. Insert immutable checkpoint into `merkle_anchors` and advance `day_end_closed_date`.

Also exports reusable Ed25519 helpers (`verify_ed25519`, `verify_niural_attestation`)
for Module D (`verify.py`) and Member 2's Niural Global Payroll proof connector (T20).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import os
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Literal
from uuid import UUID, uuid4

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from .canonical import assert_no_floats, canonical_dumps
from .crypto_errors import CooperativeNotFoundError, LedgerError
from .merkle import build_proof


def merkle_root(entry_hashes: list[str]) -> str:
    """Use the receipt API Merkle format so anchors and proofs share one root."""
    if not entry_hashes:
        raise ValueError("Cannot anchor an empty business day")
    return str(build_proof(entry_hashes, 0)["root"])

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Constants & Default Paths
# ---------------------------------------------------------------------------

DOMAIN_ANCHOR: bytes = b"sahakarishield.v1:anchor\x00"
DOMAIN_NIURAL_PROOF: bytes = b"sahakarishield.v1:niural-proof\x00"

PROVIDER_RFC3161_TSA: Literal["RFC3161_TSA"] = "RFC3161_TSA"
PROVIDER_LOCAL_DEV_KEY: Literal["LOCAL_DEV_KEY"] = "LOCAL_DEV_KEY"
AnchorProvider = Literal["RFC3161_TSA", "LOCAL_DEV_KEY"]

DEFAULT_FREETSA_URL: str = "https://freetsa.org/tsr"
DEFAULT_TSA_TIMEOUT_S: float = 5.0

_API_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_KEYS_DIR = _API_ROOT / "keys"
DEFAULT_CHECKPOINT_PRIVKEY_PATH = DEFAULT_KEYS_DIR / "demo_checkpoint_ed25519.pem"
DEFAULT_CHECKPOINT_PUBKEY_PATH = DEFAULT_KEYS_DIR / "demo_checkpoint_ed25519.pub.pem"
DEFAULT_NIURAL_PRIVKEY_PATH = DEFAULT_KEYS_DIR / "demo_niural_issuer_ed25519.pem"
DEFAULT_NIURAL_PUBKEY_PATH = DEFAULT_KEYS_DIR / "demo_niural_issuer_ed25519.pub.pem"
DEFAULT_FREETSA_CACERT_PATH = DEFAULT_KEYS_DIR / "freetsa_tsa.crt"

_HEX64_RE = re.compile(r"^[0-9a-f]{64}$")


# ---------------------------------------------------------------------------
# Domain Exceptions
# ---------------------------------------------------------------------------


class AnchorAlreadyClosedError(LedgerError):
    """Raised when `batch_date` is on or before the cooperative's `day_end_closed_date`."""

    http_status: int = 409


class EmptyBusinessDayError(LedgerError):
    """Raised when no ledger entries exist for `(coop_id, batch_date)`."""

    http_status: int = 422


class AnchorKeyError(LedgerError):
    """Raised when a required Ed25519 key file is missing or invalid."""

    http_status: int = 500


# ---------------------------------------------------------------------------
# Typed Contracts
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class TSAResult:
    provider: AnchorProvider
    tsa_token_der: bytes | None
    tsa_url: str | None
    fallback_reason: str | None = None


@dataclass(frozen=True, slots=True)
class DayEndCloseResult:
    anchor_id: UUID
    coop_id: UUID
    batch_date: date
    from_seq: int
    to_seq: int
    entry_count: int
    merkle_root_hex: str
    anchor_provider: AnchorProvider
    ed25519_sig_b64: str
    tsa_token_b64: str | None
    tsa_url: str | None
    tsa_fallback_reason: str | None
    closed_by_user_id: UUID | None
    anchored_at: datetime


TSAClientFn = Callable[[bytes], TSAResult]


# ---------------------------------------------------------------------------
# Reusable Ed25519 Helpers (Shared with Verify & Niural Payroll Proof T20)
# ---------------------------------------------------------------------------


def _resolve_path(explicit: Path | str | None, env_var: str, default: Path) -> Path:
    if explicit is not None:
        return Path(explicit)
    env_val = os.getenv(env_var)
    return Path(env_val) if env_val else default


def load_ed25519_private_key(path: Path | str | None = None) -> Ed25519PrivateKey:
    key_path = _resolve_path(
        path, "SAHAKARI_CHECKPOINT_PRIVKEY_PATH", DEFAULT_CHECKPOINT_PRIVKEY_PATH
    )
    if not key_path.exists():
        raise AnchorKeyError(
            f"Ed25519 private key not found at {key_path}. "
            "Run `python apps/api/scripts/gen_keys.py` first."
        )
    key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise AnchorKeyError(f"Expected Ed25519 private key at {key_path}, got {type(key).__name__}")
    return key


def load_ed25519_public_key(path: Path | str | None = None) -> Ed25519PublicKey:
    key_path = _resolve_path(
        path, "SAHAKARI_CHECKPOINT_PUBKEY_PATH", DEFAULT_CHECKPOINT_PUBKEY_PATH
    )
    if not key_path.exists():
        raise AnchorKeyError(
            f"Ed25519 public key not found at {key_path}. "
            "Run `python apps/api/scripts/gen_keys.py` first."
        )
    key = serialization.load_pem_public_key(key_path.read_bytes())
    if not isinstance(key, Ed25519PublicKey):
        raise AnchorKeyError(f"Expected Ed25519 public key at {key_path}, got {type(key).__name__}")
    return key


def sign_ed25519(private_key: Ed25519PrivateKey, message: bytes) -> bytes:
    """Return raw 64-byte Ed25519 signature over `message`."""
    return private_key.sign(message)


def verify_ed25519(
    public_key: Ed25519PublicKey,
    message: bytes,
    signature: bytes,
) -> bool:
    """Verify an Ed25519 signature. Returns False cleanly on any mismatch or malformed input."""
    if not isinstance(signature, (bytes, bytearray)) or len(signature) != 64:
        return False
    try:
        public_key.verify(bytes(signature), message)
        return True
    except (InvalidSignature, ValueError, TypeError):
        return False


def sign_niural_attestation(
    payload: Mapping[str, Any],
    *,
    private_key_path: Path | str | None = None,
) -> str:
    """Sign a Niural EOR/Wallet income attestation JSON dict (returns base64 Ed25519 sig)."""
    assert_no_floats(payload, path="$.niural_attestation")
    key_path = _resolve_path(
        private_key_path, "SAHAKARI_NIURAL_PRIVKEY_PATH", DEFAULT_NIURAL_PRIVKEY_PATH
    )
    priv = load_ed25519_private_key(key_path)
    message = DOMAIN_NIURAL_PROOF + canonical_dumps(dict(payload))
    return base64.b64encode(sign_ed25519(priv, message)).decode("ascii")


def verify_niural_attestation(
    payload: Mapping[str, Any],
    signature_b64: str,
    *,
    public_key_path: Path | str | None = None,
) -> bool:
    """Verify a base64 Ed25519 signature on a Niural Payroll/Wallet income proof (T20 helper)."""
    try:
        assert_no_floats(payload, path="$.niural_attestation")
        sig_bytes = base64.b64decode(signature_b64, validate=True)
        key_path = _resolve_path(
            public_key_path, "SAHAKARI_NIURAL_PUBKEY_PATH", DEFAULT_NIURAL_PUBKEY_PATH
        )
        pub = load_ed25519_public_key(key_path)
        message = DOMAIN_NIURAL_PROOF + canonical_dumps(dict(payload))
    except Exception:
        return False
    return verify_ed25519(pub, message, sig_bytes)


# ---------------------------------------------------------------------------
# Canonical Anchor Message Builder
# ---------------------------------------------------------------------------


def build_anchor_message(
    *,
    coop_id: UUID | str,
    batch_date: date | str,
    from_seq: int,
    to_seq: int,
    entry_count: int,
    merkle_root_hex: str,
) -> bytes:
    """Build deterministic domain-separated RFC 8785 bytes signed by Ed25519 and TSA."""
    if not isinstance(merkle_root_hex, str) or not _HEX64_RE.fullmatch(merkle_root_hex):
        raise ValueError(
            f"merkle_root_hex must be 64 lowercase hex chars, got {merkle_root_hex!r}"
        )
    for name, val in (("from_seq", from_seq), ("to_seq", to_seq), ("entry_count", entry_count)):
        if isinstance(val, bool) or not isinstance(val, int) or val <= 0:
            raise ValueError(f"{name} must be a positive int, got {val!r}")
    if from_seq > to_seq:
        raise ValueError(f"from_seq ({from_seq}) cannot exceed to_seq ({to_seq})")

    batch_date_str = batch_date.isoformat() if isinstance(batch_date, date) else str(batch_date)
    payload = {
        "coop_id": str(coop_id),
        "batch_date": batch_date_str,
        "from_seq": from_seq,
        "to_seq": to_seq,
        "entry_count": entry_count,
        "merkle_root_hex": merkle_root_hex,
    }
    return DOMAIN_ANCHOR + canonical_dumps(payload)


# ---------------------------------------------------------------------------
# RFC 3161 External Witness Client (FreeTSA + RSA/ECDSA Verify + Fallback)
# ---------------------------------------------------------------------------


def _coerce_tsa_token_der(raw_response: Any) -> bytes:
    """Extract raw DER bytes cleanly across rfc3161ng / pyasn1 return variants."""
    if isinstance(raw_response, (bytes, bytearray)):
        return bytes(raw_response)

    if isinstance(raw_response, tuple) and raw_response:
        return _coerce_tsa_token_der(raw_response[0])

    try:
        from pyasn1.codec.der import encoder as der_encoder

        return bytes(der_encoder.encode(raw_response))
    except Exception as exc:
        raise TypeError(
            f"Unsupported rfc3161ng timestamp return type: {type(raw_response).__name__}"
        ) from exc


def _verify_tsa_token(token_der: bytes, cert_bytes: bytes, message: bytes) -> None:
    """Verify an RFC 3161 token, supporting both RSA and ECDSA TSA certificates."""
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
    # In CMS SignedData, eContent is an OCTET STRING wrapping the TSTInfo DER
    if raw_econtent and raw_econtent[0] == 0x04:
        tst_info_bytes = bytes(
            der_decoder.decode(raw_econtent, asn1Spec=univ.OctetString())[0]
        )
    else:
        tst_info_bytes = raw_econtent

    tst_info, _ = der_decoder.decode(tst_info_bytes, asn1Spec=rfc3161.TSTInfo())

    # 1. Verify messageImprint matches SHA-256(message)
    expected_digest = hashlib.sha256(message).digest()
    token_digest = bytes(tst_info["messageImprint"]["hashedMessage"])
    if not hmac.compare_digest(token_digest, expected_digest):
        raise ValueError("TSA token messageImprint does not match anchor_message SHA-256")

    # 2. Verify CMS SignerInfo signature against pinned FreeTSA certificate
    signer_info = signed_data["signerInfos"][0]
    signature = bytes(signer_info["signature"])
    signed_attrs = signer_info["signedAttrs"]

    if signed_attrs.hasValue():
        # RFC 5652: re-encode SignedAttrs with EXPLICIT SET OF tag (0x31) for verification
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

def request_tsa_timestamp(
    message: bytes,
    *,
    tsa_url: str | None = None,
    ca_cert_path: Path | str | None = None,
    timeout_s: float = DEFAULT_TSA_TIMEOUT_S,
    allow_external_tsa: bool = True,
) -> TSAResult:
    """Request an RFC 3161 timestamp from FreeTSA; never raises on network/TSA outage.

    Returns `provider='RFC3161_TSA'` with DER bytes on success, or cleanly degrades
    to `provider='LOCAL_DEV_KEY'` with a descriptive `fallback_reason`.
    """
    resolved_url = tsa_url or os.getenv("SAHAKARI_FREETSA_URL") or DEFAULT_FREETSA_URL

    if not allow_external_tsa:
        return TSAResult(
            provider=PROVIDER_LOCAL_DEV_KEY,
            tsa_token_der=None,
            tsa_url=None,
            fallback_reason="External TSA disabled by caller (historic/offline mode).",
        )

    cert_file = _resolve_path(
        ca_cert_path, "SAHAKARI_FREETSA_CACERT_PATH", DEFAULT_FREETSA_CACERT_PATH
    )
    if not cert_file.exists():
        reason = f"Pinned FreeTSA cert missing at {cert_file}; fell back to LOCAL_DEV_KEY."
        logger.warning(reason)
        return TSAResult(
            provider=PROVIDER_LOCAL_DEV_KEY,
            tsa_token_der=None,
            tsa_url=resolved_url,
            fallback_reason=reason,
        )

    try:
        import rfc3161ng

        cert_bytes = cert_file.read_bytes()
        stamper = rfc3161ng.RemoteTimestamper(
            resolved_url,
            certificate=None,
            hashname="sha256",
            timeout=timeout_s,
        )
        raw_token = stamper.timestamp(data=message)
        token_der = _coerce_tsa_token_der(raw_token)
        if not token_der:
            raise ValueError("Empty DER token returned by TSA")

        # Verify immediately against pinned FreeTSA cert (supports both RSA & EC keys)
        _verify_tsa_token(token_der, cert_bytes, message)
        return TSAResult(
            provider=PROVIDER_RFC3161_TSA,
            tsa_token_der=token_der,
            tsa_url=resolved_url,
            fallback_reason=None,
        )
    except Exception as exc:
        reason = f"FreeTSA unavailable ({type(exc).__name__}: {exc}); fell back to LOCAL_DEV_KEY."
        logger.warning(reason)
        return TSAResult(
            provider=PROVIDER_LOCAL_DEV_KEY,
            tsa_token_der=None,
            tsa_url=resolved_url,
            fallback_reason=reason,
        )


# ---------------------------------------------------------------------------
# Core Service: close_business_day()
# ---------------------------------------------------------------------------


async def close_business_day(
    session: AsyncSession,
    coop_id: UUID,
    batch_date: date,
    *,
    closed_by_user_id: UUID | None = None,
    private_key_path: Path | str | None = None,
    tsa_url: str | None = None,
    ca_cert_path: Path | str | None = None,
    timeout_s: float = DEFAULT_TSA_TIMEOUT_S,
    allow_external_tsa: bool = True,
    tsa_client: TSAClientFn | None = None,
) -> DayEndCloseResult:
    """Seal `batch_date` for `coop_id` with a Merkle root, Ed25519 signature, and RFC 3161 TSA.

    Requires a fresh `AsyncSession` not already inside a transaction.
    """
    if session.in_transaction():
        raise RuntimeError(
            "close_business_day() must own the transaction boundary; "
            "pass a fresh AsyncSession with no active transaction."
        )

    production = os.getenv("APP_ENV", "development").lower() == "production"
    configured_private_key = private_key_path or os.getenv("SAHAKARI_CHECKPOINT_PRIVKEY_PATH")
    if production and configured_private_key is None:
        raise AnchorKeyError(
            "Production day-end requires SAHAKARI_CHECKPOINT_PRIVKEY_PATH; demo keys are not allowed."
        )
    if production and not os.getenv("SAHAKARI_CHECKPOINT_PUBKEY_PATH"):
        raise AnchorKeyError(
            "Production day-end requires SAHAKARI_CHECKPOINT_PUBKEY_PATH; demo keys are not allowed."
        )
    private_key = load_ed25519_private_key(configured_private_key)
    coop_id_str = str(coop_id)

    async with session.begin():
        # 1. Explicit READ COMMITTED + RLS tenant context
        await session.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED"))
        await session.execute(
            text("SELECT set_config('app.current_tenant_id', :coop_id, true)"),
            {"coop_id": coop_id_str},
        )

        # 2. Same advisory lock key as Module B `append_entry` so writes & close never race
        await session.execute(
            text(
                "SELECT pg_advisory_xact_lock("
                "CAST(hashtext('sahakari:ledger:' || CAST(:coop_id AS text)) AS bigint)"
                ")"
            ),
            {"coop_id": coop_id_str},
        )

        # 3. Verify cooperative exists and `batch_date` is not already closed
        coop_row = (
            await session.execute(
                text(
                    "SELECT coop_id, day_end_closed_date "
                    "FROM cooperatives "
                    "WHERE coop_id = :coop_id"
                ),
                {"coop_id": coop_id},
            )
        ).mappings().first()

        if coop_row is None:
            raise CooperativeNotFoundError(
                f"Cooperative {coop_id_str} not found or inaccessible under RLS."
            )

        closed_date: date | None = coop_row["day_end_closed_date"]
        if closed_date is not None and batch_date <= closed_date:
            raise AnchorAlreadyClosedError(
                f"business_date={batch_date.isoformat()} is already closed "
                f"(day_end_closed_date={closed_date.isoformat()})."
            )

        # 4. Fetch all ledger entries for `batch_date` in strict seq_no order
        entry_rows = (
            await session.execute(
                text(
                    "SELECT seq_no, entry_hash "
                    "FROM ledger_entries "
                    "WHERE coop_id = :coop_id AND business_date = :batch_date "
                    "ORDER BY seq_no ASC"
                ),
                {"coop_id": coop_id, "batch_date": batch_date},
            )
        ).mappings().all()

        if not entry_rows:
            raise EmptyBusinessDayError(
                f"No ledger entries found for coop_id={coop_id_str} on {batch_date.isoformat()}."
            )

        from_seq = int(entry_rows[0]["seq_no"])
        to_seq = int(entry_rows[-1]["seq_no"])
        entry_hashes = [str(row["entry_hash"]) for row in entry_rows]
        entry_count = len(entry_hashes)

        # 5. Compute daily Merkle root using FROZEN Module A `merkle.py`
        root_hex = merkle_root(entry_hashes)

        # 6. Build canonical anchor_message and sign with Ed25519
        anchor_msg = build_anchor_message(
            coop_id=coop_id,
            batch_date=batch_date,
            from_seq=from_seq,
            to_seq=to_seq,
            entry_count=entry_count,
            merkle_root_hex=root_hex,
        )
        sig_bytes = sign_ed25519(private_key, anchor_msg)
        sig_b64 = base64.b64encode(sig_bytes).decode("ascii")

        # 7. Request RFC 3161 TSA timestamp (5s timeout + graceful LOCAL_DEV_KEY fallback)
        if tsa_client is not None:
            try:
                tsa_res = tsa_client(anchor_msg)
            except Exception as exc:
                tsa_res = TSAResult(
                    provider=PROVIDER_LOCAL_DEV_KEY,
                    tsa_token_der=None,
                    tsa_url=tsa_url,
                    fallback_reason=(
                        f"Injected TSA client failed ({type(exc).__name__}: {exc}); "
                        "fell back to LOCAL_DEV_KEY."
                    ),
                )
        else:
            tsa_res = request_tsa_timestamp(
                anchor_msg,
                tsa_url=tsa_url,
                ca_cert_path=ca_cert_path,
                timeout_s=timeout_s,
                allow_external_tsa=allow_external_tsa,
            )

        if production and tsa_res.provider != PROVIDER_RFC3161_TSA:
            raise AnchorKeyError(
                "Production day-end requires a verified external RFC 3161 timestamp; "
                f"TSA fallback was: {tsa_res.fallback_reason or 'unknown reason'}"
            )

        anchor_id = uuid4()
        anchored_at = datetime.now(timezone.utc)
        tsa_token_b64 = (
            base64.b64encode(tsa_res.tsa_token_der).decode("ascii")
            if tsa_res.tsa_token_der is not None
            else None
        )

        # 8. Insert immutable Merkle anchor checkpoint
        await session.execute(
            text(
                "INSERT INTO merkle_anchors ("
                "  anchor_id, coop_id, batch_date, seq_from, seq_to, leaf_count, "
                "  merkle_root_hex, ed25519_sig_hex, witness_type, witness_token_b64, "
                "  anchored_by, created_at"
                ") VALUES ("
                "  :anchor_id, :coop_id, :batch_date, :seq_from, :seq_to, :leaf_count, "
                "  :merkle_root_hex, :ed25519_sig_hex, :witness_type, :witness_token_b64, "
                "  :anchored_by, :created_at"
                ")"
            ),
            {
                "anchor_id": anchor_id,
                "coop_id": coop_id,
                "batch_date": batch_date,
                "seq_from": from_seq,
                "seq_to": to_seq,
                "leaf_count": entry_count,
                "merkle_root_hex": root_hex,
                "ed25519_sig_hex": sig_bytes.hex(),
                "witness_type": tsa_res.provider,
                "witness_token_b64": tsa_token_b64,
                "anchored_by": closed_by_user_id,
                "created_at": anchored_at,
            },
        )

        # 9. Advance `cooperatives.day_end_closed_date` to block future back-dating
        await session.execute(
            text(
                "UPDATE cooperatives "
                "SET day_end_closed_date = :batch_date "
                "WHERE coop_id = :coop_id"
            ),
            {"batch_date": batch_date, "coop_id": coop_id},
        )

    tsa_token_b64 = (
        base64.b64encode(tsa_res.tsa_token_der).decode("ascii")
        if tsa_res.tsa_token_der is not None
        else None
    )

    return DayEndCloseResult(
        anchor_id=anchor_id,
        coop_id=coop_id,
        batch_date=batch_date,
        from_seq=from_seq,
        to_seq=to_seq,
        entry_count=entry_count,
        merkle_root_hex=root_hex,
        anchor_provider=tsa_res.provider,
        ed25519_sig_b64=sig_b64,
        tsa_token_b64=tsa_token_b64,
        tsa_url=tsa_res.tsa_url,
        tsa_fallback_reason=tsa_res.fallback_reason,
        closed_by_user_id=closed_by_user_id,
        anchored_at=anchored_at,
    )
