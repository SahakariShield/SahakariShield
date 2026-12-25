from fastapi import APIRouter,Depends,File,HTTPException,UploadFile
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.auth import require_roles
from app.core.db import get_db
from app.core.rls import set_tenant_context
from app.ledger.recon import parse_bank_csv,reconcile_rows
router=APIRouter(prefix="/recon",tags=["bank reconciliation"])
@router.post("/upload-csv")
async def upload(file:UploadFile=File(...),user:dict=Depends(require_roles(["MANAGER","AAMA_ADMIN"])),db:AsyncSession=Depends(get_db)):
 if not file.filename or not file.filename.lower().endswith(".csv"): raise HTTPException(415,"Upload a CSV file")
 content=await file.read(10*1024*1024+1)
 if len(content)>10*1024*1024: raise HTTPException(413,"CSV exceeds 10 MB")
 try:
  rows=parse_bank_csv(content)
  await set_tenant_context(db,user["coop_id"])
  result=await reconcile_rows(db,user["coop_id"],rows)
  await db.commit()
  return result
 except ValueError as e:
  await db.rollback()
  raise HTTPException(422,str(e))
 except Exception:
  await db.rollback()
  raise
