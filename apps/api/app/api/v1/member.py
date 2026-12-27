"""Depositor self-service and verified payroll import endpoints."""
import base64
import binascii
import json
from datetime import timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_roles
from app.core.db import get_db
from app.member.credit import get_credit_eligibility
from app.member.exposure import get_member_exposure
from app.member.payroll import verify_niural_proof
from app.models import Cooperative, LedgerEntry, Member

router = APIRouter(prefix="/member", tags=["member"])
MEMBER_ROLES = ["DEPOSITOR", "MANAGER", "AAMA_ADMIN"]


async def _member_and_coop(user: dict, db: AsyncSession):
    member = (
        await db.execute(
            select(Member).where(
                Member.member_id == user["member_id"],
                Member.coop_id == user["coop_id"],
            )
        )
    ).scalar_one_or_none()
    coop = (
        await db.execute(
            select(Cooperative).where(Cooperative.coop_id == user["coop_id"])
        )
    ).scalar_one_or_none()
    if member is None or coop is None:
        raise HTTPException(404, "Member or cooperative not found")
    return member, coop


def _max_eligible_paisa(coop: Cooperative, member: Member) -> int:
    statutory_cap = int(coop.primary_capital_paisa) * 15 // 100
    return max(0, statutory_cap - int(member.active_debt_paisa))


@router.get("/me/exposure")
async def exposure(
    user: dict = Depends(require_roles(MEMBER_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    result = await get_member_exposure(user, db)
    member, coop = await _member_and_coop(user, db)
    exposure_paisa = int(result["capital_exposure_paisa"])
    net_cushion = max(0, exposure_paisa - int(member.active_debt_paisa))
    equity_pct = (
        (Decimal(net_cushion) * Decimal(100) / Decimal(exposure_paisa)).quantize(Decimal("0.01"))
        if exposure_paisa
        else Decimal("0.00")
    )
    recent_rows = (
        await db.execute(
            select(LedgerEntry)
            .where(
                LedgerEntry.coop_id == user["coop_id"],
                LedgerEntry.member_id == member.member_id,
            )
            .order_by(LedgerEntry.seq_no.desc())
            .limit(40)
        )
    ).scalars().all()
    m_str = str(member.member_id).lower()
    m_code = (
        f"M{m_str[4:8]}"
        if m_str.startswith("bbbb") and m_str[8:32] == "-0000-4000-8000-00000000" and m_str[4:8] == m_str[32:36]
        else m_str
    )
    recent_entries = [
        {
            "id": row.transaction_id,
            "coop_slug": coop.slug,
            "timestamp": (
                (row.created_at + timedelta(hours=5, minutes=45)).strftime("%b %d, %I:%M %p NST")
                if row.created_at
                else row.business_date.isoformat()
            ),
            "member_id": m_code,
            "member_name": member.full_name_en or member.full_name,
            "transaction_type": row.entry_type,
            "payment_channel": "CONNECT_IPS" if row.channel == "CONNECTIPS" else row.channel,
            "amount_paisa": int(row.amount_paisa),
            "reference_no": row.reference_no,
            "purpose": row.purpose,
            "guarantor_role": row.guarantor_role or "NONE",
            "status": "COMMITTED",
        }
        for row in recent_rows
        if row.entry_type in {"DEPOSIT", "WITHDRAWAL", "LOAN_DISBURSEMENT", "LOAN_REPAYMENT"}
    ]
    coop_deposits = int(getattr(coop, "total_deposits_paisa", 0) or 0)
    coop_reserve = int(getattr(coop, "liquid_reserve_paisa", 0) or 0)
    coop_liq_pct = round((coop_reserve * 100.0) / coop_deposits, 2) if coop_deposits > 0 else 0.0
    return {
        **result,
        "active_debt_paisa": int(member.active_debt_paisa),
        "share_capital_paisa": int(member.share_capital_paisa),
        "equity_cushion_pct": str(equity_pct),
        "recent_entries": recent_entries,
        "coop_stats": {
            "total_deposits_paisa": coop_deposits,
            "primary_capital_paisa": int(coop.primary_capital_paisa or 0),
            "liquid_reserve_paisa": coop_reserve,
            "liquidity_pct": coop_liq_pct,
            "npl_pct": float(coop.npl_pct) if coop.npl_pct is not None else 0.0,
        },
        "slices": [
            {"key": "savings", "amount_paisa": int(member.regular_savings_paisa)},
            {"key": "capital_exposure", "amount_paisa": exposure_paisa},
            {"key": "active_debt", "amount_paisa": int(member.active_debt_paisa)},
        ],
    }


@router.get("/me/credit-eligibility")
async def credit(
    user: dict = Depends(require_roles(MEMBER_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    result = await get_credit_eligibility(user, db)
    member, coop = await _member_and_coop(user, db)
    return {
        **result,
        "score": result["behavior_score"],
        "max_eligible_paisa": _max_eligible_paisa(coop, member),
        "guarantors": [],
    }


class PayrollProof(BaseModel):
    employer_name: str | None = Field(default=None, min_length=1, max_length=255)
    signed_proof_token: str | None = Field(default=None, min_length=1, max_length=20_000)
    proof: dict | None = None

    @model_validator(mode="after")
    def require_proof_source(self):
        if self.proof is None and self.signed_proof_token is None:
            raise ValueError("Provide signed_proof_token")
        return self


def _decode_signed_token(token: str) -> dict:
    """Accept JSON or base64url-encoded JSON proof envelopes signed by Niural."""
    try:
        decoded = json.loads(token)
    except json.JSONDecodeError:
        try:
            raw = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4))
            decoded = json.loads(raw)
        except (binascii.Error, UnicodeDecodeError, json.JSONDecodeError, ValueError):
            raise HTTPException(
                422,
                "signed_proof_token must contain a JSON proof envelope or base64url JSON envelope",
            )
    if not isinstance(decoded, dict):
        raise HTTPException(422, "signed_proof_token must decode to a JSON object")
    return decoded


@router.post("/me/import-niural-proof")
async def payroll(
    payload: PayrollProof,
    user: dict = Depends(require_roles(MEMBER_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    proof = payload.proof if payload.proof is not None else _decode_signed_token(
        payload.signed_proof_token or ""
    )
    if payload.employer_name:
        token_employer = proof.get("employer_name")
        if token_employer is not None and token_employer != payload.employer_name:
            raise HTTPException(422, "employer_name does not match the signed proof")
        proof["employer_name"] = payload.employer_name

    result = await verify_niural_proof(proof, user, db)
    eligibility = await get_credit_eligibility(user, db)
    member, coop = await _member_and_coop(user, db)
    await db.commit()
    return {
        **result,
        "new_score": eligibility["behavior_score"],
        "new_max_eligible_paisa": _max_eligible_paisa(coop, member),
    }
