from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import AliasChoices, BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_roles
from app.core.db import get_db
from app.core.realtime import queue_event, publish_committed_events
from app.intelligence.worker import run_tier2_scan
from app.ledger.service import append_entry
from app.models import LedgerEntry, TransactionDraft
from app.policy.engine import validate_transaction

router = APIRouter(prefix="/transactions", tags=["transactions"])


class Tx(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    amount_paisa: int = Field(gt=0, strict=True)
    entry_type: str = Field(
        min_length=1, max_length=40,
        validation_alias=AliasChoices("entry_type", "transaction_type"),
    )
    channel: str = Field(
        min_length=1, max_length=40,
        validation_alias=AliasChoices("channel", "payment_channel"),
    )
    member_id: UUID
    reference_no: str = Field(min_length=1, max_length=64)
    purpose: str = Field(min_length=1, max_length=4000)
    business_date: date | None = None
    guarantor_role: str = Field(default="NONE", pattern="^(NONE|PEER_MEMBER|BOARD_DIRECTOR)$")
    guarantor_member_id: UUID | None = None
    interest_spread_pct: Decimal | None = Field(default=None, ge=0, le=Decimal(100))
    tenure_months: int | None = Field(default=None, gt=0)
    collateral_type: str = Field(
        default="NONE",
        pattern="^(NONE|PEER_GUARANTEE|SAVINGS_BACKED|LAND_PROPERTY|GOLD_SILVER)$",
    )
    payload: dict = Field(default_factory=dict)


def _format_npr(paisa: int) -> str:
    rupees, cents = divmod(abs(int(paisa)), 100)
    digits = str(rupees)
    if len(digits) > 3:
        tail, head = digits[-3:], digits[:-3]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        digits = ",".join(groups + [tail])
    return f"NPR {'-' if paisa < 0 else ''}{digits}.{cents:02d}"


async def _ensure_unique_voucher(db: AsyncSession, reference_no: str) -> None:
    existing = (
        await db.execute(
            select(LedgerEntry.ledger_id).where(LedgerEntry.reference_no == reference_no)
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(409, "Duplicate voucher reference_no")


def _blocked_response(policy: dict) -> dict:
    fields = []
    for violation in policy["violations"]:
        field = violation.get("field", "transaction")
        actual = violation.get("actual", "Provided value")
        legal_limit = violation.get("legal_limit", "Statutory requirement")
        if field == "amount_paisa" and str(actual).isdigit():
            actual = _format_npr(int(actual))
        if field == "amount_paisa" and str(legal_limit).isdigit():
            legal_limit = _format_npr(int(legal_limit))
        if field == "liquid_reserve_paisa":
            if str(actual).lstrip("-").isdigit():
                actual = _format_npr(int(actual))
            if str(legal_limit).isdigit():
                legal_limit = _format_npr(int(legal_limit))
        fields.append({
            "field": field,
            "actual": str(actual),
            "legal_limit": str(legal_limit),
            "law_citation": violation.get("law_citation", violation["rule_code"]),
            "message": violation.get("detail", "Transaction violates a statutory rule."),
        })
    return {
        "error": "Blocked by Tier-1 EMMA Statutory Law Gate.",
        "flagged_fields": fields,
    }


@router.post("/validate")
async def validate(
    payload: Tx,
    user: dict = Depends(require_roles(["TELLER", "MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    transaction = payload.model_dump()
    await _ensure_unique_voucher(db, payload.reference_no)
    policy = await validate_transaction(transaction, user, db)
    if not policy["valid"]:
        return JSONResponse(status_code=422, content=_blocked_response(policy))
    return {"valid": True, "rules_checked": policy["rules_checked"]}


@router.post("/drafts", status_code=201)
async def create_draft(
    payload: Tx,
    user: dict = Depends(require_roles(["TELLER", "MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    """Create a pending transaction; maker identity is derived from the JWT."""
    if payload.entry_type == "ASC_VERDICT":
        raise HTTPException(422, "ASC verdicts use the signed ASC verdict endpoint")
    if payload.entry_type == "LOAN_DISBURSEMENT" and user["role"] == "TELLER":
        raise HTTPException(403, "TELLER cannot create LOAN_DISBURSEMENT")
    await _ensure_unique_voucher(db, payload.reference_no)
    existing = (await db.execute(select(TransactionDraft.draft_id).where(
        TransactionDraft.coop_id == user["coop_id"],
        TransactionDraft.reference_no == payload.reference_no,
        TransactionDraft.status == "PENDING",
    ))).scalar_one_or_none()
    if existing:
        raise HTTPException(409, "A pending draft already uses this voucher reference")
    transaction = payload.model_dump(mode="json")
    # Actor identities are reserved server-owned audit fields. Do not persist
    # similarly named client metadata where it could confuse downstream review.
    client_metadata = transaction.get("payload")
    if isinstance(client_metadata, dict):
        for reserved_key in ("maker_user_id", "checker_user_id", "_maker_user_id"):
            client_metadata.pop(reserved_key, None)
    policy = await validate_transaction(transaction, user, db)
    if not policy["valid"]:
        return JSONResponse(status_code=422, content=_blocked_response(policy))
    draft = TransactionDraft(
        coop_id=user["coop_id"], maker_user_id=user["user_id"],
        reference_no=payload.reference_no, transaction_json=transaction,
        status="PENDING",
    )
    db.add(draft)
    await db.flush()
    queue_event(db, user["coop_id"], "draft_created", {"draft_id": str(draft.draft_id), "reference_no": draft.reference_no})
    return {"draft_id": str(draft.draft_id), "status": draft.status,
            "reference_no": draft.reference_no, "maker_user_id": str(draft.maker_user_id)}


@router.get("/drafts")
async def list_pending_drafts(
    user: dict = Depends(require_roles(["MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    drafts = (await db.execute(select(TransactionDraft).where(
        TransactionDraft.coop_id == user["coop_id"],
        TransactionDraft.status == "PENDING",
        TransactionDraft.maker_user_id != user["user_id"],
    ).order_by(TransactionDraft.created_at.asc()))).scalars().all()
    return [{"draft_id": str(d.draft_id), "reference_no": d.reference_no,
             "maker_user_id": str(d.maker_user_id), "created_at": d.created_at.isoformat() if d.created_at else None,
             "transaction": d.transaction_json} for d in drafts]


@router.post("/drafts/{draft_id}/approve")
async def approve_draft(
    draft_id: UUID,
    background_tasks: BackgroundTasks,
    user: dict = Depends(require_roles(["MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    draft = (await db.execute(select(TransactionDraft).where(
        TransactionDraft.draft_id == draft_id,
        TransactionDraft.coop_id == user["coop_id"],
    ).with_for_update())).scalar_one_or_none()
    if draft is None:
        raise HTTPException(404, "Transaction draft not found")
    if draft.status != "PENDING":
        raise HTTPException(409, "Transaction draft has already been decided")
    if draft.maker_user_id == user["user_id"]:
        raise HTTPException(403, "The maker cannot approve their own transaction")
    transaction = Tx.model_validate(draft.transaction_json).model_dump()
    transaction["_maker_user_id"] = str(draft.maker_user_id)
    await _ensure_unique_voucher(db, draft.reference_no)
    policy = await validate_transaction(transaction, user, db)
    if not policy["valid"]:
        return JSONResponse(status_code=422, content=_blocked_response(policy))
    result = await append_entry(transaction, user, db)
    draft.status = "COMMITTED"
    draft.checker_user_id = user["user_id"]
    draft.ledger_id = UUID(result["ledger_id"])
    draft.decided_at = datetime.now(UTC)
    queue_event(db, user["coop_id"], "transaction_committed", {"draft_id": str(draft.draft_id), "ledger_id": result["ledger_id"]})
    await db.commit()
    await publish_committed_events(db)
    if transaction["entry_type"] in {"LOAN_DISBURSEMENT", "LOAN_REPAYMENT"}:
        background_tasks.add_task(run_tier2_scan, str(user["coop_id"]), result["ledger_id"])
    return {**result, "draft_id": str(draft.draft_id), "status": draft.status}


@router.post("/drafts/{draft_id}/reject")
async def reject_draft(
    draft_id: UUID,
    user: dict = Depends(require_roles(["MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    draft = (await db.execute(select(TransactionDraft).where(
        TransactionDraft.draft_id == draft_id,
        TransactionDraft.coop_id == user["coop_id"],
    ).with_for_update())).scalar_one_or_none()
    if draft is None:
        raise HTTPException(404, "Transaction draft not found")
    if draft.status != "PENDING":
        raise HTTPException(409, "Transaction draft has already been decided")
    if draft.maker_user_id == user["user_id"]:
        raise HTTPException(403, "The maker cannot reject their own transaction")
    draft.status = "REJECTED"
    draft.checker_user_id = user["user_id"]
    draft.decided_at = datetime.now(UTC)
    queue_event(db, user["coop_id"], "draft_rejected", {"draft_id": str(draft.draft_id)})
    await db.commit()
    await publish_committed_events(db)
    return {"draft_id": str(draft.draft_id), "status": draft.status}


@router.post("/commit")
async def commit(
    payload: Tx,
    background_tasks: BackgroundTasks,
    user: dict = Depends(require_roles(["TELLER", "MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    if payload.entry_type != "ASC_VERDICT":
        raise HTTPException(409, "Direct commits are disabled. Create a transaction draft and obtain approval from a different manager.")
    if payload.entry_type == "ASC_VERDICT":
        raise HTTPException(422, "ASC verdicts must be submitted through the signed ASC verdict endpoint")
    if payload.entry_type == "LOAN_DISBURSEMENT" and user["role"] == "TELLER":
        raise HTTPException(403, "TELLER cannot commit LOAN_DISBURSEMENT")
    transaction = payload.model_dump()
    await _ensure_unique_voucher(db, payload.reference_no)
    policy = await validate_transaction(transaction, user, db)
    if not policy["valid"]:
        return JSONResponse(status_code=422, content=_blocked_response(policy))
    try:
        result = await append_entry(transaction, user, db)
    except HTTPException as exc:
        if exc.status_code == 422 and isinstance(exc.detail, dict) and "violations" in exc.detail:
            return JSONResponse(status_code=422, content=_blocked_response(exc.detail))
        raise
    queue_event(db, user["coop_id"], "transaction_committed", {"ledger_id": result["ledger_id"], "transaction_id": result.get("transaction_id")})
    await db.commit()
    await publish_committed_events(db)
    if payload.entry_type in {"LOAN_DISBURSEMENT", "LOAN_REPAYMENT"}:
        background_tasks.add_task(run_tier2_scan, str(user["coop_id"]), result["ledger_id"])
    return result

