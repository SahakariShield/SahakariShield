from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel,Field
from app.core.auth import require_roles
router=APIRouter(prefix="/member",tags=["member"])
@router.get("/me/exposure")
async def exposure(user:dict=Depends(require_roles(["DEPOSITOR","MANAGER","AAMA_ADMIN"]))):
    try: from app.member.exposure import get_member_exposure
    except ImportError: raise HTTPException(503,"Member 1/2 exposure and Merkle proof integration pending")
    return await get_member_exposure(user)
@router.get("/me/credit-eligibility")
async def credit(user:dict=Depends(require_roles(["DEPOSITOR","MANAGER","AAMA_ADMIN"]))):
    try: from app.member.credit import get_credit_eligibility
    except ImportError: raise HTTPException(503,"Member 2 Behavioral Micro-Credit integration pending")
    return await get_credit_eligibility(user)
class PayrollProof(BaseModel):
    proof:dict=Field(description="Signed Niural payroll proof JSON")
@router.post("/me/import-niural-proof")
async def payroll(payload:PayrollProof,user:dict=Depends(require_roles(["DEPOSITOR","MANAGER","AAMA_ADMIN"]))):
    try: from app.member.payroll import verify_niural_proof
    except ImportError: raise HTTPException(503,"Member 2 Niural proof verifier integration pending")
    return await verify_niural_proof(payload.proof,user)
