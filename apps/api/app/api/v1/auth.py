"""Phone-first cooperative authentication with legacy email login support."""
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, EmailStr, Field, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import (
    ACCESS_TOKEN_MINUTES,
    ALLOWED_ROLES,
    create_access_token,
    get_current_user,
    hash_password,
    verify_password,
)
from app.core.db import get_db
from app.core.rls import set_tenant_context
from app.models import Member, User

router = APIRouter(prefix="/auth", tags=["authentication"])
PHONE_PATTERN = r"^(98|97)\d{8}$"


class LoginRequest(BaseModel):
    coop_id: UUID
    phone: str | None = Field(default=None, pattern=PHONE_PATTERN)
    email: EmailStr | None = None
    password: str = Field(min_length=1, max_length=256)

    @model_validator(mode="after")
    def require_identifier(self):
        if not self.phone and not self.email:
            raise ValueError("Provide phone or email")
        return self


class RegisterRequest(BaseModel):
    full_name: str = Field(min_length=2, max_length=255)
    phone: str = Field(pattern=PHONE_PATTERN)
    password: str = Field(min_length=10, max_length=256)
    coop_id: UUID
    role: str = "DEPOSITOR"
    email: EmailStr | None = None


@router.post("/login")
async def login(payload: LoginRequest, db: AsyncSession = Depends(get_db)):
    await set_tenant_context(db, payload.coop_id)
    query = select(User).where(User.coop_id == payload.coop_id)
    if payload.phone:
        query = query.where(User.phone == payload.phone)
    else:
        query = query.where(User.email == payload.email)
    user = (await db.execute(query)).scalar_one_or_none()

    # Legacy accounts may have the phone stored on the linked member first.
    if user is None and payload.phone:
        member = (
            await db.execute(
                select(Member).where(
                    Member.coop_id == payload.coop_id,
                    Member.phone == payload.phone,
                )
            )
        ).scalar_one_or_none()
        if member is not None:
            user = (
                await db.execute(
                    select(User).where(
                        User.coop_id == payload.coop_id,
                        User.member_id == member.member_id,
                    )
                )
            ).scalar_one_or_none()

    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(401, "Invalid credentials")
    if user.role not in ALLOWED_ROLES:
        raise HTTPException(403, "Unknown role")

    user_name = getattr(user, "email", None) or getattr(user, "phone", None) or "Member"
    linked_member_id = getattr(user, "member_id", None)
    if linked_member_id is not None:
        linked_member = (
            await db.execute(
                select(Member).where(
                    Member.member_id == linked_member_id,
                    Member.coop_id == payload.coop_id,
                )
            )
        ).scalar_one_or_none()
        if linked_member is not None:
            user_name = linked_member.full_name_en

    return {
        "access_token": create_access_token(
            user_id=user.user_id, coop_id=user.coop_id, role=user.role
        ),
        "token_type": "bearer",
        "expires_in": ACCESS_TOKEN_MINUTES * 60,
        "role": user.role,
        "coop_id": str(user.coop_id),
        "user_name": user_name,
        "member_id": str(linked_member_id) if linked_member_id is not None else None,
        "phone": getattr(user, "phone", None),
    }


@router.post("/register", status_code=201)
async def register(payload: RegisterRequest, db: AsyncSession = Depends(get_db)):
    # Public self-registration must never allow privilege escalation.
    if payload.role != "DEPOSITOR":
        raise HTTPException(403, "Self-registration is limited to DEPOSITOR role")
    await set_tenant_context(db, payload.coop_id)

    existing_member = (
        await db.execute(
            select(Member).where(Member.phone == payload.phone)
        )
    ).scalar_one_or_none()
    existing_user = (
        await db.execute(
            select(User).where(User.phone == payload.phone)
        )
    ).scalar_one_or_none()
    if existing_member is not None or existing_user is not None:
        raise HTTPException(409, "Phone number is already registered")

    member = Member(
        coop_id=payload.coop_id,
        full_name=payload.full_name,
        full_name_en=payload.full_name,
        phone=payload.phone,
        email=str(payload.email) if payload.email else None,
    )
    db.add(member)
    await db.flush()

    user = User(
        coop_id=payload.coop_id,
        member_id=member.member_id,
        role="DEPOSITOR",
        phone=payload.phone,
        email=str(payload.email) if payload.email else None,
        password_hash=hash_password(payload.password),
    )
    db.add(user)
    await db.flush()

    token = create_access_token(
        user_id=user.user_id, coop_id=user.coop_id, role=user.role
    )
    return {
        "access_token": token,
        "token_type": "bearer",
        "expires_in": ACCESS_TOKEN_MINUTES * 60,
        "role": user.role,
        "coop_id": str(user.coop_id),
        "user_name": member.full_name_en,
        "member_id": str(member.member_id),
    }


@router.get("/me")
async def me(user: dict = Depends(get_current_user)):
    return {
        "user_id": str(user["user_id"]),
        "coop_id": str(user["coop_id"]),
        "role": user["role"],
        "email": user.get("email"),
        "phone": user.get("phone"),
    }
