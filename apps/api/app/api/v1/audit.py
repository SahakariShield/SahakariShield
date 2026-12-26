"""SahakariShield Audit & Anchoring API Routes (Module C / T11; extended in Module D / T12)."""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import date, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.ledger.anchor import (
    AnchorAlreadyClosedError,
    AnchorKeyError,
    AnchorProvider,
    DayEndCloseResult,
    EmptyBusinessDayError,
    close_business_day,
)
from app.ledger.service import CooperativeNotFoundError

router = APIRouter(prefix="/api/v1/audit", tags=["audit"])

ALLOWED_CLOSE_ROLES: frozenset[str] = frozenset({"MANAGER", "AAMA_ADMIN"})


@dataclass(frozen=True, slots=True)
class AuditActor:
    user_id: UUID
    coop_id: UUID
    role: str


class DayEndCloseRequest(BaseModel):
    batch_date: date = Field(
        ...,
        description="Business date (YYYY-MM-DD) to seal with a daily Merkle root.",
    )
    allow_external_tsa: bool = Field(
        default=True,
        description="Attempt FreeTSA RFC 3161 timestamping before falling back to LOCAL_DEV_KEY.",
    )


class DayEndCloseResponse(BaseModel):
    anchor_id: UUID
    coop_id: UUID
    batch_date: date
    from_seq: int
    to_seq: int
    entry_count: int
    merkle_root_hex: str
    anchor_provider: AnchorProvider
    ed25519_sig_b64: str
    tsa_token_b64: str | None = None
    tsa_url: str | None = None
    tsa_fallback_reason: str | None = None
    closed_by_user_id: UUID | None = None
    anchored_at: datetime


# ---------------------------------------------------------------------------
# Integration Hooks (M4 binds real DB + JWT RBAC via app.dependency_overrides)
# ---------------------------------------------------------------------------


async def get_db_session() -> AsyncIterator[AsyncSession]:
    """Dependency hook replaced by M4's AsyncSessionLocal provider in `app/main.py`."""
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Database session dependency is not wired yet.",
    )
    yield  # pragma: no cover


async def get_audit_actor() -> AuditActor:
    """Dependency hook replaced by M4's JWT RBAC guard in `app/main.py`."""
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Authentication dependency is not wired yet.",
    )


# ---------------------------------------------------------------------------
# Route: POST /api/v1/audit/day-end-close
# ---------------------------------------------------------------------------


@router.post(
    "/day-end-close",
    response_model=DayEndCloseResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Seal a business day with a Merkle root, Ed25519 signature, and RFC 3161 TSA anchor",
)
async def day_end_close_endpoint(
    body: DayEndCloseRequest,
    session: AsyncSession = Depends(get_db_session),
    actor: AuditActor = Depends(get_audit_actor),
) -> DayEndCloseResponse:
    if actor.role not in ALLOWED_CLOSE_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Role {actor.role!r} cannot perform Day-End Close; requires MANAGER or AAMA_ADMIN.",
        )

    try:
        result: DayEndCloseResult = await close_business_day(
            session,
            actor.coop_id,
            body.batch_date,
            closed_by_user_id=actor.user_id,
            allow_external_tsa=body.allow_external_tsa,
        )
    except CooperativeNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except AnchorAlreadyClosedError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except EmptyBusinessDayError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    except AnchorKeyError as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc)
        ) from exc

    return DayEndCloseResponse(
        anchor_id=result.anchor_id,
        coop_id=result.coop_id,
        batch_date=result.batch_date,
        from_seq=result.from_seq,
        to_seq=result.to_seq,
        entry_count=result.entry_count,
        merkle_root_hex=result.merkle_root_hex,
        anchor_provider=result.anchor_provider,
        ed25519_sig_b64=result.ed25519_sig_b64,
        tsa_token_b64=result.tsa_token_b64,
        tsa_url=result.tsa_url,
        tsa_fallback_reason=result.tsa_fallback_reason,
        closed_by_user_id=result.closed_by_user_id,
        anchored_at=result.anchored_at,
    )