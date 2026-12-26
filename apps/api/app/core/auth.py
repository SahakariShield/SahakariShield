"""JWT authentication and role-based authorization."""
import os
from datetime import datetime,timedelta,timezone
from typing import Callable
from uuid import UUID
import jwt
from fastapi import Depends,HTTPException
from fastapi.security import HTTPAuthorizationCredentials,HTTPBearer
from passlib.context import CryptContext
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.db import get_db
from app.core.rls import set_tenant_context
from app.models import User
SECRET_KEY=os.getenv("JWT_SECRET_KEY","local-development-only-change-me")
ALGORITHM="HS256"
ACCESS_TOKEN_MINUTES=int(os.getenv("ACCESS_TOKEN_MINUTES","60"))
pwd_context=CryptContext(schemes=["bcrypt"],deprecated="auto")
bearer=HTTPBearer(auto_error=False)
ALLOWED_ROLES={"TELLER","MANAGER","ASC_AUDITOR","DEPOSITOR","AAMA_ADMIN"}
def verify_password(plain:str,hashed:str)->bool: return pwd_context.verify(plain,hashed)
def hash_password(password:str)->str: return pwd_context.hash(password)
def create_access_token(*,user_id:UUID,coop_id:UUID,role:str)->str:
 if role not in ALLOWED_ROLES: raise ValueError(f"Unknown role: {role}")
 now=datetime.now(timezone.utc)
 return jwt.encode({"sub":str(user_id),"coop_id":str(coop_id),"role":role,"iat":now,"exp":now+timedelta(minutes=ACCESS_TOKEN_MINUTES)},SECRET_KEY,algorithm=ALGORITHM)
async def get_current_user(credentials:HTTPAuthorizationCredentials|None=Depends(bearer),db:AsyncSession=Depends(get_db))->dict:
 if credentials is None: raise HTTPException(status_code=401,detail="Bearer token required")
 try:
  claims=jwt.decode(credentials.credentials,SECRET_KEY,algorithms=[ALGORITHM])
  user_id,coop_id,role=UUID(claims["sub"]),UUID(claims["coop_id"]),claims["role"]
  if not isinstance(role,str): raise ValueError("Invalid role")
 except (jwt.PyJWTError,KeyError,TypeError,ValueError): raise HTTPException(401,"Invalid or expired access token")
 if role not in ALLOWED_ROLES: raise HTTPException(403,"Unknown role")
 await set_tenant_context(db,coop_id)
 user=(await db.execute(select(User).where(User.user_id==user_id,User.coop_id==coop_id))).scalar_one_or_none()
 if user is None or user.role!=role: raise HTTPException(401,"User no longer exists or role has changed")
 return {"user_id":user.user_id,"coop_id":user.coop_id,"member_id":user.member_id,"role":user.role,"email":user.email}
def require_roles(roles:list[str])->Callable:
 invalid=set(roles)-ALLOWED_ROLES
 if invalid: raise ValueError(f"Unknown roles: {sorted(invalid)}")
 async def dependency(user:dict=Depends(get_current_user))->dict:
  if user["role"] not in roles: raise HTTPException(403,"Insufficient role permissions")
  return user
 return dependency
