"""Ledger verification, day-end Merkle anchoring, and safe demo tamper controls."""
import hashlib
import os
from datetime import UTC, date, datetime
from typing import Any

import rfc8785
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_roles
from app.core.db import get_db
from app.core.rls import set_tenant_context
from app.ledger.merkle import build_proof
from app.models import LedgerEntry, MerkleAnchor

router = APIRouter(tags=["ledger audit"])
DEMO_TAMPER_ACTIVE = False
AUDIT_ROLES = ["ASC_AUDITOR", "AAMA_ADMIN"]


class DayEndCloseRequest(BaseModel):
    batch_date: date | None = None


def _entry_material(entry: LedgerEntry) -> dict[str, Any]:
    material = {
        "ledger_id": str(entry.ledger_id),
        "coop_id": str(entry.coop_id),
        "seq_no": entry.seq_no,
        "business_date": entry.business_date.isoformat(),
        "entry_type": entry.entry_type,
        "channel": entry.channel,
        "member_id": str(entry.member_id) if entry.member_id else None,
        "amount_paisa": entry.amount_paisa,
    }
    if not str(entry.transaction_id).startswith("LEGACY-"):
        material.update({
            "transaction_id": entry.transaction_id,
            "reference_no": entry.reference_no,
            "purpose": entry.purpose,
            "guarantor_role": entry.guarantor_role,
            "guarantor_member_id": str(entry.guarantor_member_id)
                if entry.guarantor_member_id else None,
            "interest_spread_pct": str(entry.interest_spread_pct)
                if entry.interest_spread_pct is not None else None,
            "tenure_months": entry.tenure_months,
            "collateral_type": entry.collateral_type,
        })
    material.update({
        "maker_user_id": str(entry.maker_user_id),
        "checker_user_id": str(entry.checker_user_id),
        "payload_json": entry.payload_json,
        "prev_hash": entry.prev_hash,
    })
    return material


def _merkle_root(entry_hashes: list[str]) -> str:
    if not entry_hashes:
        return hashlib.sha256(b"").hexdigest()
    return str(build_proof(entry_hashes, 0)["root"])


async def _load_entries(db: AsyncSession, coop_id, *, batch_date: date | None = None):
    query = select(LedgerEntry).where(LedgerEntry.coop_id == coop_id)
    if batch_date is not None:
        query = query.where(LedgerEntry.business_date == batch_date)
    return (
        await db.execute(query.order_by(LedgerEntry.seq_no.asc()))
    ).scalars().all()


async def _verify_chain(db: AsyncSession, coop_id) -> dict[str, Any]:
    entries = await _load_entries(db, coop_id)
    previous_hash = None
    expected_seq = 1
    for entry in entries:
        if entry.seq_no != expected_seq or entry.prev_hash != previous_hash:
            return {
                "status": "TAMPERED",
                "broken_seq_no": entry.seq_no,
                "reason": "Ledger sequence or previous-hash link is broken",
            }
        calculated = hashlib.sha256(rfc8785.dumps(_entry_material(entry))).hexdigest()
        if calculated != entry.entry_hash:
            return {
                "status": "TAMPERED",
                "broken_seq_no": entry.seq_no,
                "reason": "Ledger entry hash does not match its canonical row",
            }
        previous_hash = entry.entry_hash
        expected_seq += 1

    anchors = (
        await db.execute(
            select(MerkleAnchor).where(MerkleAnchor.coop_id == coop_id)
        )
    ).scalars().all()
    for anchor in anchors:
        batch = await _load_entries(db, coop_id, batch_date=anchor.batch_date)
        hashes = [row.entry_hash for row in batch]
        if len(hashes) != anchor.leaf_count or _merkle_root(hashes) != anchor.merkle_root_hex:
            return {
                "status": "TAMPERED",
                "broken_seq_no": anchor.seq_from or None,
                "reason": f"Merkle anchor mismatch for {anchor.batch_date.isoformat()}",
            }
    if DEMO_TAMPER_ACTIVE:
        return {
            "status": "TAMPERED",
            "broken_seq_no": entries[-1].seq_no if entries else None,
            "reason": "Demo DBA tamper simulation is active; no ledger rows were modified",
        }
    return {"status": "VERIFIED", "entries_checked": len(entries), "anchors_checked": len(anchors)}


@router.post("/audit/day-end-close")
async def day_end_close(
    payload: DayEndCloseRequest | None = None,
    user: dict = Depends(require_roles(["MANAGER"])),
    db: AsyncSession = Depends(get_db),
):
    await set_tenant_context(db, user["coop_id"])
    batch_date = (payload.batch_date if payload else None) or datetime.now(UTC).date()
    existing = (
        await db.execute(
            select(MerkleAnchor).where(
                MerkleAnchor.coop_id == user["coop_id"],
                MerkleAnchor.batch_date == batch_date,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(409, "Day-end close already exists for this date")

    entries = await _load_entries(db, user["coop_id"], batch_date=batch_date)
    hashes = [entry.entry_hash for entry in entries]
    root = _merkle_root(hashes)
    signature_hex = ""
    witness_type = "LOCAL_HASH_ONLY"
    private_key_pem = os.getenv("LEDGER_ED25519_PRIVATE_KEY")
    if private_key_pem:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

        try:
            private_key = serialization.load_pem_private_key(
                private_key_pem.encode("utf-8"), password=None
            )
        except (ValueError, TypeError) as exc:
            raise HTTPException(503, "LEDGER_ED25519_PRIVATE_KEY is invalid") from exc
        if not isinstance(private_key, Ed25519PrivateKey):
            raise HTTPException(503, "LEDGER_ED25519_PRIVATE_KEY must be Ed25519")
        signature_hex = private_key.sign(bytes.fromhex(root)).hex()
        witness_type = "ED25519"
    elif os.getenv("APP_ENV", "development").lower() != "development":
        raise HTTPException(503, "LEDGER_ED25519_PRIVATE_KEY is required for production anchoring")

    anchor = MerkleAnchor(
        coop_id=user["coop_id"],
        batch_date=batch_date,
        seq_from=entries[0].seq_no if entries else 0,
        seq_to=entries[-1].seq_no if entries else 0,
        leaf_count=len(entries),
        merkle_root_hex=root,
        ed25519_sig_hex=signature_hex,
        witness_type=witness_type,
        anchored_by=user["user_id"],
    )
    db.add(anchor)
    await db.flush()
    await db.commit()
    return {"merkle_root": root, "batch_date": batch_date.isoformat(), "leaf_count": len(entries)}


@router.get("/audit/verify")
async def verify_ledger(
    user: dict = Depends(require_roles(AUDIT_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    await set_tenant_context(db, user["coop_id"])
    return await _verify_chain(db, user["coop_id"])


@router.get("/verify/{leaf_hash}")
async def verify_receipt(
    leaf_hash: str,
    db: AsyncSession = Depends(get_db),
):
    if len(leaf_hash) != 64 or any(ch not in "0123456789abcdefABCDEF" for ch in leaf_hash):
        raise HTTPException(422, "leaf_hash must be a SHA-256 hex digest")
    entry = (
        await db.execute(select(LedgerEntry).where(LedgerEntry.entry_hash == leaf_hash.lower()))
    ).scalar_one_or_none()
    if entry is None:
        raise HTTPException(404, "Ledger receipt not found")
    anchor = (
        await db.execute(
            select(MerkleAnchor).where(
                MerkleAnchor.coop_id == entry.coop_id,
                MerkleAnchor.batch_date == entry.business_date,
            )
        )
    ).scalar_one_or_none()
    if anchor is None:
        raise HTTPException(404, "Receipt has not yet been included in a day-end anchor")
    entries = await _load_entries(db, entry.coop_id, batch_date=entry.business_date)
    hashes = [row.entry_hash for row in entries]
    index = next(i for i, value in enumerate(hashes) if value == entry.entry_hash)
    proof = build_proof(hashes, index)
    if proof["root"] != anchor.merkle_root_hex:
        raise HTTPException(409, "Receipt proof does not match the published anchor")
    return {
        "leaf_hash": entry.entry_hash,
        "transaction_id": entry.transaction_id,
        "batch_date": anchor.batch_date.isoformat(),
        "merkle_root": anchor.merkle_root_hex,
        "leaf_count": anchor.leaf_count,
        "proof": proof,
    }


def _require_demo_mode() -> None:
    if os.getenv("APP_ENV", "development").lower() != "development":
        raise HTTPException(404, "Demo controls are disabled outside development")


@router.post("/demo/simulate-dba-tamper")
async def simulate_dba_tamper(
    user: dict = Depends(require_roles(["MANAGER", "AAMA_ADMIN"])),
):
    global DEMO_TAMPER_ACTIVE
    _require_demo_mode()
    DEMO_TAMPER_ACTIVE = True
    return {
        "status": "SIMULATED",
        "message": "Verification will report TAMPERED; immutable ledger rows were not changed.",
    }


@router.post("/demo/reset")
async def reset_demo(
    user: dict = Depends(require_roles(["MANAGER", "AAMA_ADMIN"])),
):
    global DEMO_TAMPER_ACTIVE
    _require_demo_mode()
    DEMO_TAMPER_ACTIVE = False
    return {"status": "RESET", "message": "Demo tamper simulation cleared."}
