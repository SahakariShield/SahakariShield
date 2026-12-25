from datetime import date
from fastapi import APIRouter,Depends,HTTPException
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.auth import require_roles
from app.core.db import get_db
from app.core.rls import set_tenant_context
from app.exports.whitepaper_pdf import render_whitepaper_pdf
from app.exports.regulatory_packs import build_regulatory_pack,SUPPORTED_PORTALS
from app.models import Cooperative,Member,Loan,MerkleAnchor
router=APIRouter(prefix="/exports",tags=["exports"])
@router.get("/whitepaper.pdf")
async def whitepaper(user:dict=Depends(require_roles(["MANAGER","ASC_AUDITOR","AAMA_ADMIN"])),db:AsyncSession=Depends(get_db)):
 await set_tenant_context(db,user["coop_id"])
 coop=(await db.execute(select(Cooperative).where(Cooperative.coop_id==user["coop_id"]))).scalar_one()
 members=(await db.execute(select(Member).where(Member.coop_id==user["coop_id"]))).scalars().all()
 loans=(await db.execute(select(Loan).where(Loan.coop_id==user["coop_id"]))).scalars().all()
 anchor=(await db.execute(select(MerkleAnchor).where(MerkleAnchor.coop_id==user["coop_id"]).order_by(MerkleAnchor.batch_date.desc()).limit(1))).scalar_one_or_none()
 report={"coop_name":coop.name,"generated_on":date.today(),"member_count":len(members),"loan_count":len(loans),"deposit_total_paisa":sum(m.regular_savings_paisa for m in members),"npl_bands":[],"merkle_root":anchor.merkle_root_hex if anchor else "NOT YET ANCHORED"}
 try: pdf=render_whitepaper_pdf(report)
 except Exception as e: raise HTTPException(500,f"PDF rendering failed: {type(e).__name__}")
 return Response(pdf,media_type="application/pdf",headers={"Content-Disposition":'attachment; filename="sahakari-whitepaper.pdf"'})
@router.get("/{portal}")
async def regulatory(portal:str,user:dict=Depends(require_roles(["MANAGER","ASC_AUDITOR","AAMA_ADMIN"])),db:AsyncSession=Depends(get_db)):
 portal=portal.lower()
 if portal not in SUPPORTED_PORTALS: raise HTTPException(404,"Supported portals: fcrs, copomis, cic, goaml")
 await set_tenant_context(db,user["coop_id"])
 members=(await db.execute(select(Member).where(Member.coop_id==user["coop_id"]))).scalars().all()
 records=[{"member_id":str(m.member_id),"joined_at":m.joined_at.isoformat(),"regular_savings_paisa":m.regular_savings_paisa} for m in members]
 name,data,mime=build_regulatory_pack(portal,records)
 return Response(data,media_type=mime,headers={"Content-Disposition":f'attachment; filename="{name}"'})
