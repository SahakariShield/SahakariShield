"""Ledger verification, day-end Merkle anchoring, and safe demo tamper controls."""
import base64
import hashlib
import os
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID

import rfc8785
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_roles
from app.core.db import get_db
from app.core.rls import set_tenant_context
from app.ledger.anchor import (
    DEFAULT_FREETSA_CACERT_PATH,
    AnchorAlreadyClosedError,
    AnchorKeyError,
    EmptyBusinessDayError,
    build_anchor_message,
    close_business_day,
    load_ed25519_public_key,
    verify_ed25519,
)
from app.ledger.merkle import build_proof
from app.ledger.verify import _verify_tsa_token
from app.ledger.versioned_hash import HASH_VERSION_V2, compute_expanded_hash
from app.models import Cooperative, LedgerEntry, Loan, LoanRepayment, Member, MerkleAnchor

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
        material = _entry_material(entry)
        if getattr(entry, "hash_version", "legacy-v1") == HASH_VERSION_V2:
            calculated = compute_expanded_hash(material)
        elif getattr(entry, "hash_version", "legacy-v1") == "legacy-v1":
            calculated = hashlib.sha256(rfc8785.dumps(material)).hexdigest()
        else:
            return {
                "status": "TAMPERED",
                "broken_seq_no": entry.seq_no,
                "reason": f"Unsupported ledger hash version: {entry.hash_version}",
            }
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
    anchor_warnings = []
    for anchor in anchors:
        batch = await _load_entries(db, coop_id, batch_date=anchor.batch_date)
        hashes = [row.entry_hash for row in batch]
        root = _merkle_root(hashes) if hashes else ""
        if len(hashes) != anchor.leaf_count or root != anchor.merkle_root_hex:
            return {
                "status": "TAMPERED",
                "broken_seq_no": anchor.seq_from or None,
                "reason": f"Merkle anchor mismatch for {anchor.batch_date.isoformat()}",
            }

        # New anchors use the domain-separated Ed25519 signature contract. Older
        # LOCAL_HASH_ONLY / ED25519 records predate this contract and remain readable.
        if anchor.witness_type in {"RFC3161_TSA", "LOCAL_DEV_KEY"}:
            try:
                message = build_anchor_message(
                    coop_id=coop_id,
                    batch_date=anchor.batch_date,
                    from_seq=anchor.seq_from,
                    to_seq=anchor.seq_to,
                    entry_count=anchor.leaf_count,
                    merkle_root_hex=root,
                )
                public_key = load_ed25519_public_key(
                    os.getenv("SAHAKARI_CHECKPOINT_PUBKEY_PATH")
                )
                signature = bytes.fromhex(anchor.ed25519_sig_hex)
                if not verify_ed25519(public_key, message, signature):
                    raise ValueError("Ed25519 anchor signature is invalid")
                if anchor.witness_type == "RFC3161_TSA":
                    if not anchor.witness_token_b64:
                        raise ValueError("RFC 3161 token is missing")
                    cert_path = os.getenv("SAHAKARI_FREETSA_CACERT_PATH") or str(
                        DEFAULT_FREETSA_CACERT_PATH
                    )
                    certificate = Path(cert_path)
                    if not certificate.is_file():
                        raise ValueError("Pinned RFC 3161 TSA certificate is missing")
                    token = base64.b64decode(anchor.witness_token_b64, validate=True)
                    _verify_tsa_token(token, certificate.read_bytes(), message)
                else:
                    anchor_warnings.append(
                        f"Anchor for {anchor.batch_date.isoformat()} uses LOCAL_DEV_KEY; "
                        "external timestamp proof is not present."
                    )
            except Exception as exc:  # noqa: BLE001 - verification must fail closed
                return {
                    "status": "TAMPERED",
                    "broken_seq_no": anchor.seq_from or None,
                    "reason": f"Cryptographic anchor verification failed for "
                    f"{anchor.batch_date.isoformat()}: {type(exc).__name__}: {exc}",
                }
        else:
            anchor_warnings.append(
                f"Legacy anchor for {anchor.batch_date.isoformat()} uses "
                f"{anchor.witness_type}; signature is not covered by the v1 anchor verifier."
            )
    if DEMO_TAMPER_ACTIVE:
        return {
            "status": "TAMPERED",
            "broken_seq_no": entries[-1].seq_no if entries else None,
            "reason": "Demo DBA tamper simulation is active; no ledger rows were modified",
        }
    return {"status": "VERIFIED", "entries_checked": len(entries), "anchors_checked": len(anchors), "warnings": anchor_warnings}


@router.post("/audit/day-end-close")
async def day_end_close(
    payload: DayEndCloseRequest | None = None,
    user: dict = Depends(require_roles(["MANAGER"])),
    db: AsyncSession = Depends(get_db),
):
    if payload and payload.batch_date:
        batch_date = payload.batch_date
    else:
        await set_tenant_context(db, user["coop_id"])
        anchored_dates = select(MerkleAnchor.batch_date).where(
            MerkleAnchor.coop_id == user["coop_id"]
        )
        latest_unanchored = (
            await db.execute(
                select(LedgerEntry.business_date)
                .where(
                    LedgerEntry.coop_id == user["coop_id"],
                    LedgerEntry.business_date.not_in(anchored_dates),
                )
                .order_by(LedgerEntry.business_date.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        batch_date = latest_unanchored or datetime.now(UTC).date()
    # End the request transaction first: close_business_day owns its READ COMMITTED
    # boundary, advisory lock, tenant context, anchor insert and close-date update.
    await db.commit()
    try:
        result = await close_business_day(
            db,
            user["coop_id"],
            batch_date,
            closed_by_user_id=user["user_id"],
            allow_external_tsa=True,
        )
    except AnchorAlreadyClosedError as exc:
        raise HTTPException(409, str(exc)) from exc
    except EmptyBusinessDayError as exc:
        raise HTTPException(422, str(exc)) from exc
    except AnchorKeyError as exc:
        raise HTTPException(503, str(exc)) from exc
    return {
        "anchor_id": str(result.anchor_id),
        "batch_date": result.batch_date.isoformat(),
        "from_seq": result.from_seq,
        "to_seq": result.to_seq,
        "entry_count": result.entry_count,
        "merkle_root": result.merkle_root_hex,
        "anchor_provider": result.anchor_provider,
        "tsa_token_b64": result.tsa_token_b64,
        "tsa_fallback_reason": result.tsa_fallback_reason,
    }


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


FEATURED_DEMO_BALANCES = {
    UUID("bbbb0002-0000-4000-8000-000000000002"): (50_000_000, 0, 5_000_000),
    UUID("bbbb0014-0000-4000-8000-000000000014"): (10_000_000, 1_500_000, 1_000_000),
    UUID("bbbb0021-0000-4000-8000-000000000021"): (18_000_000, 0, 1_500_000),
    UUID("bbbb0031-0000-4000-8000-000000000031"): (8_500_000, 35_000_000, 1_000_000),
    UUID("bbbb0037-0000-4000-8000-000000000037"): (24_000_000, 0, 2_000_000),
    UUID("bbbb0042-0000-4000-8000-000000000042"): (62_000_000, 0, 2_500_000),
    UUID("bbbb0088-0000-4000-8000-000000000088"): (4_500_000, 10_000_000, 500_000),
}


@router.post("/demo/reset")
async def reset_demo(
    reset_balances: bool = False,
    user: dict = Depends(require_roles(["MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    global DEMO_TAMPER_ACTIVE
    _require_demo_mode()
    DEMO_TAMPER_ACTIVE = False
    if reset_balances:
        coop_id = user["coop_id"]
        await set_tenant_context(db, coop_id)
        coop = (
            await db.execute(select(Cooperative).where(Cooperative.coop_id == coop_id))
        ).scalar_one_or_none()
        members = (
            await db.execute(select(Member).where(Member.coop_id == coop_id))
        ).scalars().all()
        for m in members:
            if m.member_id in FEATURED_DEMO_BALANCES:
                sav, debt, share = FEATURED_DEMO_BALANCES[m.member_id]
                m.regular_savings_paisa = sav
                m.active_debt_paisa = debt
                m.share_capital_paisa = share
        try:
            async with db.begin_nested():
                for mid, (_sav, target_debt, _share) in FEATURED_DEMO_BALANCES.items():
                    member_loans = (
                        await db.execute(
                            select(Loan)
                            .where(Loan.coop_id == coop_id, Loan.borrower_id == mid)
                            .order_by(Loan.created_at.asc())
                        )
                    ).scalars().all()
                    if not member_loans:
                        continue
                    kept_loan = member_loans[0] if target_debt > 0 else None
                    drop_ids = [
                        ln.loan_id for ln in member_loans if kept_loan is None or ln.loan_id != kept_loan.loan_id
                    ]
                    if drop_ids:
                        await db.execute(
                            delete(LoanRepayment).where(LoanRepayment.loan_id.in_(drop_ids))
                        )
                        await db.execute(delete(Loan).where(Loan.loan_id.in_(drop_ids)))
                    if kept_loan is not None:
                        kept_loan.principal_paisa = target_debt
        except Exception:
            pass
        if coop is not None:
            total_dep = sum(int(m.regular_savings_paisa or 0) for m in members)
            coop.total_deposits_paisa = total_dep
            coop.liquid_reserve_paisa = (total_dep * 25) // 100
            if coop.tenant_type == "SACCOS":
                coop.npl_pct = Decimal("3.10")
        await db.commit()
        return {"status": "RESET", "message": "Demo tamper flag cleared and demo balances restored."}
    return {"status": "RESET", "message": "Demo tamper simulation cleared."}
