from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_roles
from app.core.db import get_db
from app.ledger.service import append_entry
from app.policy.engine import validate_transaction

router = APIRouter(prefix="/transactions", tags=["transactions"])


class Tx(BaseModel):
    amount_paisa: int = Field(gt=0)
    entry_type: str = Field(min_length=1, max_length=40)
    channel: str = Field(min_length=1, max_length=40)
    member_id: str | None = None
    payload: dict = Field(default_factory=dict)


@router.post("/validate")
async def validate(
    payload: Tx,
    user: dict = Depends(require_roles(["TELLER", "MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    return await validate_transaction(payload.model_dump(), user, db)


@router.post("/commit")
async def commit(
    payload: Tx,
    user: dict = Depends(require_roles(["MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    maker_id = payload.payload.get("maker_user_id")
    if maker_id is not None and str(maker_id) == str(user["user_id"]):
        raise HTTPException(422, "Maker and checker must differ")
    return await append_entry(payload.model_dump(), user, db)
