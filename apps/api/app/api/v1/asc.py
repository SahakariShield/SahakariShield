from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.asc.service import (
    get_alert_queue,
    get_pre_deadline_sweep,
    get_weekly_digest,
    sign_and_seal_verdict,
)
from app.core.auth import require_roles
from app.core.db import get_db
from app.intelligence.worker import get_coop_collusion_graph, run_tier2_scan

router = APIRouter(prefix="/asc", tags=["ASC auditor"])
ASC_ROLES = ["ASC_AUDITOR", "AAMA_ADMIN"]


@router.get("/alerts")
async def alerts(
    user: dict = Depends(require_roles(ASC_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    return await get_alert_queue(user, db)


@router.post("/scan")
async def scan_existing_demo_data(
    user: dict = Depends(require_roles(ASC_ROLES)),
):
    """Run an idempotent AI review over existing tenant loans; never changes ledger data."""
    result = await run_tier2_scan(str(user["coop_id"]))
    return result or {"scanned_loans": 0, "created_count": 0, "created_alerts": [], "auto_freeze": False}


@router.get("/collusion-graph")
async def graph(
    user: dict = Depends(require_roles(ASC_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    return await get_coop_collusion_graph(db, str(user["coop_id"]))


@router.get("/weekly-digest")
async def weekly_digest(
    user: dict = Depends(require_roles(ASC_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    return await get_weekly_digest(user, db)


@router.get("/pre-deadline-sweep")
async def pre_deadline_sweep(
    user: dict = Depends(require_roles(ASC_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    return await get_pre_deadline_sweep(user, db)


class Verdict(BaseModel):
    verdict: str = Field(
        pattern="^(CLEARED_WITH_EVIDENCE|ESCALATE_BOARD_FREEZE_AND_EGM|CONFIRM_FRAUD_GENERATE_GOAML_STR)$"
    )
    rationale: str = Field(min_length=10, max_length=4000)


@router.post("/alerts/{alert_id}/verdict")
async def verdict(
    alert_id: UUID,
    payload: Verdict,
    user: dict = Depends(require_roles(ASC_ROLES)),
    db: AsyncSession = Depends(get_db),
):
    result = await sign_and_seal_verdict(alert_id, payload.model_dump(), user, db)
    await db.commit()
    return result
