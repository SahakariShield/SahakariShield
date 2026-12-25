from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel,EmailStr,Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.auth import create_access_token,get_current_user,verify_password
from app.core.db import get_db
from app.core.rls import set_tenant_context
from app.models import User
router=APIRouter(prefix="/auth",tags=["authentication"])
class LoginRequest(BaseModel):
 coop_id:str
 email:EmailStr
 password:str=Field(min_length=1,max_length=256)
@router.post("/login")
async def login(payload:LoginRequest,db:AsyncSession=Depends(get_db)):
 await set_tenant_context(db,payload.coop_id)
 user=(await db.execute(select(User).where(User.coop_id==payload.coop_id,User.email==payload.email))).scalar_one_or_none()
 if user is None or not verify_password(payload.password,user.password_hash): raise HTTPException(401,"Invalid credentials")
 return {"access_token":create_access_token(user_id=user.user_id,coop_id=user.coop_id,role=user.role),"token_type":"bearer","expires_in":3600}
@router.get("/me")
async def me(user:dict=Depends(get_current_user)):
 return {"user_id":str(user["user_id"]),"coop_id":str(user["coop_id"]),"role":user["role"],"email":user["email"]}
