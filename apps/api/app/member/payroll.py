"""Niural Ed25519 payroll-proof verification and replay protection."""

import base64
import binascii
import hashlib
import os
from datetime import UTC, date, datetime, timedelta
from typing import Any
from uuid import UUID

import rfc8785
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi import HTTPException
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rls import set_tenant_context
from app.models import PayrollVerification


def _required_public_key() -> Ed25519PublicKey:
    key_pem = os.getenv("NIURAL_ED25519_PUBLIC_KEY")
    if not key_pem and os.getenv("SAHAKARI_USE_DEMO_KEYS", "").lower() == "true":
        from app.ledger.anchor import DEFAULT_NIURAL_PUBKEY_PATH
        if DEFAULT_NIURAL_PUBKEY_PATH.is_file():
            key_pem = DEFAULT_NIURAL_PUBKEY_PATH.read_text(encoding="utf-8")
    if not key_pem:
        raise HTTPException(503, "NIURAL_ED25519_PUBLIC_KEY is required to verify payroll proofs")
    try:
        key = serialization.load_pem_public_key(key_pem.encode("utf-8"))
    except (ValueError, TypeError):
        raise HTTPException(503, "NIURAL_ED25519_PUBLIC_KEY must be a PEM public key")
    if not isinstance(key, Ed25519PublicKey):
        raise HTTPException(503, "NIURAL_ED25519_PUBLIC_KEY must contain an Ed25519 key")
    return key


async def verify_niural_proof(
    proof: dict[str, Any], user: dict[str, Any], db: AsyncSession
) -> dict[str, Any]:
    member_id = user.get("member_id")
    if member_id is None:
        raise HTTPException(403, "This user is not linked to a cooperative member")
    required = {
        "issuer",
        "proof_id",
        "member_id",
        "period_start",
        "period_end",
        "gross_income_paisa",
        "issued_at",
        "signature",
    }
    supplied_fields = set(proof)
    if supplied_fields not in {frozenset(required), frozenset(required | {"employer_name"})}:
        raise HTTPException(
            422, detail={"message": "Invalid proof fields", "required": sorted(required | {"employer_name"})}
        )
    employer_name = proof.get("employer_name", "")
    if not isinstance(employer_name, str) or len(employer_name) > 255:
        raise HTTPException(422, "employer_name must be text of at most 255 characters")
    if proof["issuer"] != "Niural":
        raise HTTPException(422, "Payroll proof issuer must be Niural")
    try:
        proof_member_id = UUID(str(proof["member_id"]))
        period_start = date.fromisoformat(proof["period_start"])
        period_end = date.fromisoformat(proof["period_end"])
        issued_at = datetime.fromisoformat(proof["issued_at"].replace("Z", "+00:00"))
    except (AttributeError, TypeError, ValueError):
        raise HTTPException(422, "Payroll proof contains invalid dates or member_id")
    income = proof["gross_income_paisa"]
    if isinstance(income, bool) or not isinstance(income, int) or income <= 0:
        raise HTTPException(422, "gross_income_paisa must be a positive integer")
    if period_end < period_start:
        raise HTTPException(422, "Payroll period end precedes its start")
    if (
        not isinstance(proof["proof_id"], str)
        or not proof["proof_id"]
        or len(proof["proof_id"]) > 160
    ):
        raise HTTPException(422, "proof_id must be a non-empty string of at most 160 characters")
    if proof_member_id != member_id:
        raise HTTPException(403, "Payroll proof belongs to a different member")
    if issued_at.tzinfo is None or issued_at > datetime.now(UTC) + timedelta(minutes=5):
        raise HTTPException(422, "Payroll proof issued_at must be a valid UTC timestamp")
    signature_text = proof["signature"]
    if not isinstance(signature_text, str):
        raise HTTPException(422, "signature must be base64 text")
    try:
        signature = base64.b64decode(signature_text, validate=True)
        public_key = _required_public_key()
        signed_material = {key: value for key, value in proof.items() if key != "signature"}
        signed_bytes = rfc8785.dumps(signed_material)
        public_key.verify(signature, signed_bytes)
    except (binascii.Error, InvalidSignature):
        raise HTTPException(422, "Payroll proof signature is invalid")

    await set_tenant_context(db, user["coop_id"])
    proof_hash = hashlib.sha256(signed_bytes + b"." + signature).hexdigest()
    verification_id = await db.scalar(
        insert(PayrollVerification)
        .values(
            coop_id=user["coop_id"],
            member_id=member_id,
            niural_proof_id=proof["proof_id"],
            employer_name=employer_name,
            proof_sha256=proof_hash,
            period_start=period_start,
            period_end=period_end,
            gross_income_paisa=income,
        )
        .on_conflict_do_nothing(constraint="uq_payroll_coop_proof")
        .returning(PayrollVerification.verification_id)
    )
    if verification_id is None:
        raise HTTPException(409, "Payroll proof has already been imported")
    return {
        "verified": True,
        "verification_id": str(verification_id),
        "proof_id": proof["proof_id"],
        "proof_sha256": proof_hash,
        "member_id": str(member_id),
    }
