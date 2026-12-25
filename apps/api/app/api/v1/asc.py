from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel,Field
from app.core.auth import require_roles
router=APIRouter(prefix="/asc",tags=["ASC auditor"])
@router.get("/alerts")
async def alerts(user:dict=Depends(require_roles(["ASC_AUDITOR","AAMA_ADMIN"]))):
    try: from app.asc.service import get_alert_queue
    except ImportError: raise HTTPException(503,"Member 2 ASC alert service integration pending")
    return await get_alert_queue(user)
@router.get("/collusion-graph")
async def graph(user:dict=Depends(require_roles(["ASC_AUDITOR","AAMA_ADMIN"]))):
    try: from app.asc.graph import build_collusion_graph
    except ImportError: raise HTTPException(503,"Member 2 NetworkX graph integration pending")
    return await build_collusion_graph(user)
class Verdict(BaseModel):
    verdict:str=Field(pattern="^(CLEARED_WITH_EVIDENCE|ESCALATE_BOARD_FREEZE_AND_EGM|CONFIRM_FRAUD_GENERATE_GOAML_STR)$")
    rationale:str=Field(min_length=10,max_length=4000)
@router.post("/alerts/{alert_id}/verdict")
async def verdict(alert_id:str,payload:Verdict,user:dict=Depends(require_roles(["ASC_AUDITOR","AAMA_ADMIN"]))):
    try: from app.asc.verifier import sign_and_seal_verdict
    except ImportError: raise HTTPException(503,"Niural Expert Verifier integration pending")
    return await sign_and_seal_verdict(alert_id,payload.model_dump(),user)
