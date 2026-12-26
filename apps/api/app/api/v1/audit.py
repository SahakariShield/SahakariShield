"""SahakariShield Audit & Anchoring API Routes (Modules C & D / T11 & T12)."""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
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
from app.ledger.verify import verify_cooperative_ledger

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


# ---------------------------------------------------------------------------
# Route: GET /api/v1/audit/verify
# ---------------------------------------------------------------------------


@router.get(
    "/verify",
    summary="Verify full SHA-256 hash chain and all daily Merkle / Ed25519 / RFC 3161 anchors",
)
async def verify_ledger_endpoint(
    coop_id: UUID | None = Query(default=None),
    session: AsyncSession = Depends(get_db_session),
    actor: AuditActor = Depends(get_audit_actor),
) -> dict[str, Any]:
    """Run full hash-chain + daily Merkle/Ed25519/RFC 3161 TSA verification."""
    target_coop_id = coop_id or actor.coop_id
    report = await verify_cooperative_ledger(session, target_coop_id)
    return {
        "coop_id": str(report.coop_id),
        "ok": report.ok,
        "entries_checked": report.entries_checked,
        "anchors_checked": report.anchors_checked,
        "chain_ok": report.chain_ok,
        "anchors_ok": report.anchors_ok,
        "elapsed_ms": report.elapsed_ms,
        "first_broken_seq": report.first_broken_seq,
        "first_broken_batch_date": (
            report.first_broken_batch_date.isoformat()
            if report.first_broken_batch_date is not None
            else None
        ),
        "failures": [
            {
                "kind": f.kind,
                "message": f.message,
                "seq_no": f.seq_no,
                "batch_date": f.batch_date.isoformat() if f.batch_date else None,
                "from_seq": f.from_seq,
                "to_seq": f.to_seq,
                "expected": f.expected,
                "actual": f.actual,
            }
            for f in report.failures
        ],
        "anchor_results": [
            {
                "anchor_id": str(a.anchor_id),
                "batch_date": a.batch_date.isoformat(),
                "from_seq": a.from_seq,
                "to_seq": a.to_seq,
                "entry_count": a.entry_count,
                "anchor_provider": a.anchor_provider,
                "ok": a.ok,
                "ed25519_valid": a.ed25519_valid,
                "tsa_valid": a.tsa_valid,
            }
            for a in report.anchor_results
        ],
        "warnings": list(report.warnings),
    }