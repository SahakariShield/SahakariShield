from fastapi import APIRouter,Depends,HTTPException
from pydantic import BaseModel,EmailStr,Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from uuid import UUID
from app.core.auth import ACCESS_TOKEN_MINUTES,ALLOWED_ROLES,create_access_token,get_current_user,verify_password
from app.core.db import get_db
from app.core.rls import set_tenant_context
from app.models import User
router=APIRouter(prefix="/auth",tags=["authentication"])
class LoginRequest(BaseModel):
 coop_id:UUID
 email:EmailStr
 password:str=Field(min_length=1,max_length=256)
@router.post("/login")
async def login(payload:LoginRequest,db:AsyncSession=Depends(get_db)):
 await set_tenant_context(db,payload.coop_id)
 user=(await db.execute(select(User).where(User.coop_id==payload.coop_id,User.email==payload.email))).scalar_one_or_none()
 if user is None or not verify_password(payload.password,user.password_hash): raise HTTPException(401,"Invalid credentials")
 if user.role not in ALLOWED_ROLES: raise HTTPException(403,"Unknown role")
 return {"access_token":create_access_token(user_id=user.user_id,coop_id=user.coop_id,role=user.role),"token_type":"bearer","expires_in":ACCESS_TOKEN_MINUTES*60}
@router.get("/me")
async def me(user:dict=Depends(get_current_user)):
 return {"user_id":str(user["user_id"]),"coop_id":str(user["coop_id"]),"role":user["role"],"email":user["email"]}
