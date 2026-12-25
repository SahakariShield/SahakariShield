from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel,Field
from app.core.auth import require_roles
router=APIRouter(prefix="/transactions",tags=["transactions"])
class Tx(BaseModel):
    amount_paisa:int=Field(gt=0)
    entry_type:str
    channel:str
    member_id:str|None=None
    payload:dict={}
@router.post("/validate")
async def validate(payload:Tx,user:dict=Depends(require_roles(["TELLER","MANAGER","AAMA_ADMIN"]))):
    try: from app.policy.engine import validate_transaction
    except ImportError: raise HTTPException(503,"Member 2 Tier-1 Policy Engine integration pending")
    return await validate_transaction(payload.model_dump(),user)
@router.post("/commit")
async def commit(payload:Tx,user:dict=Depends(require_roles(["MANAGER","AAMA_ADMIN"]))):
    if payload.payload.get("maker_user_id")==payload.payload.get("checker_user_id"): raise HTTPException(422,"Maker and checker must differ")
    try: from app.ledger.service import append_entry
    except ImportError: raise HTTPException(503,"Member 1 append_entry integration pending")
    return await append_entry(payload.model_dump(),user)
