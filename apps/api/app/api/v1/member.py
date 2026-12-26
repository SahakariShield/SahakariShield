"""Depositor self-service and verified payroll import endpoints."""
import base64
import binascii
import json
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_roles
from app.core.db import get_db
from app.member.credit import get_credit_eligibility
from app.member.exposure import get_member_exposure
from app.member.payroll import verify_niural_proof
from app.models import Cooperative, Member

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
    member, _coop = await _member_and_coop(user, db)
    exposure_paisa = int(result["capital_exposure_paisa"])
    net_cushion = max(0, exposure_paisa - int(member.active_debt_paisa))
    equity_pct = (
        (Decimal(net_cushion) * Decimal(100) / Decimal(exposure_paisa)).quantize(Decimal("0.01"))
        if exposure_paisa
        else Decimal("0.00")
    )
    return {
        **result,
        "active_debt_paisa": int(member.active_debt_paisa),
        "equity_cushion_pct": str(equity_pct),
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


@router.get("/lookup")
async def lookup_member(
    phone: str = Query(min_length=10, max_length=15),
    user: dict = Depends(require_roles(["TELLER", "MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    member = (await db.execute(select(Member).where(
        Member.coop_id == user["coop_id"], Member.phone == phone
    ))).scalar_one_or_none()
    if member is None:
        raise HTTPException(404, "Member phone is not registered in this cooperative")
    return {"member_id": str(member.member_id), "full_name": member.full_name_en, "phone": member.phone}
