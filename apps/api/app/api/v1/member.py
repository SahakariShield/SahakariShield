from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_roles
from app.core.db import get_db
from app.member.credit import get_credit_eligibility
from app.member.exposure import get_member_exposure
from app.member.payroll import verify_niural_proof

router = APIRouter(prefix="/member", tags=["member"])
MEMBER_ROLES = ["DEPOSITOR", "MANAGER", "AAMA_ADMIN"]


@router.get("/me/exposure")
async def exposure(
    user: dict = Depends(require_roles(MEMBER_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    return await get_member_exposure(user, db)


@router.get("/me/credit-eligibility")
async def credit(
    user: dict = Depends(require_roles(MEMBER_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    return await get_credit_eligibility(user, db)


class PayrollProof(BaseModel):
    proof: dict = Field(description="Signed Niural payroll proof JSON")


@router.post("/me/import-niural-proof")
async def payroll(
    payload: PayrollProof,
    user: dict = Depends(require_roles(MEMBER_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    return await verify_niural_proof(payload.proof, user, db)
