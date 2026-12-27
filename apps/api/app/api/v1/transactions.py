from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import AliasChoices, BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_roles
from app.core.db import get_db
from app.core.rls import set_tenant_context
from app.intelligence.worker import run_tier2_scan
from app.ledger.service import append_entry
from app.models import Cooperative, LedgerEntry, Member, MerkleAnchor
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
    interest_spread_pct: Decimal | None = Field(default=None, ge=0, le=Decimal("100"))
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


def _member_code(member_id: UUID | None) -> str:
    if member_id is None:
        return "SYSTEM"
    s = str(member_id).lower()
    if s.startswith("bbbb") and s[8:32] == "-0000-4000-8000-00000000" and s[4:8] == s[32:36]:
        return f"M{s[4:8]}"
    return s


@router.get("/live-state")
async def live_state(
    user: dict = Depends(require_roles(["TELLER", "MANAGER", "ASC_AUDITOR", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    coop_id = user["coop_id"]
    await set_tenant_context(db, coop_id)
    coop = (
        await db.execute(select(Cooperative).where(Cooperative.coop_id == coop_id))
    ).scalar_one_or_none()
    if coop is None:
        raise HTTPException(404, "Cooperative not found")

    anchor = (
        await db.execute(
            select(MerkleAnchor)
            .where(MerkleAnchor.coop_id == coop_id)
            .order_by(MerkleAnchor.batch_date.desc())
            .limit(1)
        )
    ).scalar_one_or_none()

    members = (
        await db.execute(
            select(Member)
            .where(Member.coop_id == coop_id)
            .order_by(Member.created_at.asc())
        )
    ).scalars().all()
    member_by_uuid = {m.member_id: m for m in members}

    total_ledger_count = int(
        (
            await db.execute(
                select(func.count(LedgerEntry.ledger_id)).where(
                    LedgerEntry.coop_id == coop_id
                )
            )
        ).scalar_one()
        or 0
    )

    entries = (
        await db.execute(
            select(LedgerEntry)
            .where(LedgerEntry.coop_id == coop_id)
            .order_by(LedgerEntry.seq_no.desc())
            .limit(100)
        )
    ).scalars().all()

    deposits = int(getattr(coop, "total_deposits_paisa", 0) or 0)
    reserve = int(getattr(coop, "liquid_reserve_paisa", 0) or 0)
    liquidity_pct = round((reserve * 100.0) / deposits, 2) if deposits > 0 else 0.0
    today_utc = datetime.now(UTC).date()
    closed_date = coop.day_end_closed_date
    next_open_date = (
        max(today_utc, closed_date + timedelta(days=1))
        if closed_date is not None
        else today_utc
    )

    featured_codes = {"M0002", "M0014", "M0021", "M0031", "M0037", "M0042", "M0088"}
    member_rows = []
    for m in members:
        code = _member_code(m.member_id)
        if code in featured_codes or not code.startswith("M"):
            member_rows.append({
                "member_id": code,
                "member_uuid": str(m.member_id),
                "coop_slug": coop.slug,
                "name_en": m.full_name_en or m.full_name,
                "name_ne": m.full_name_ne or m.full_name_en or m.full_name,
                "phone": m.phone or "",
                "role": "BOARD_DIRECTOR" if getattr(m, "is_director", False) else "DEPOSITOR",
                "savings_paisa": int(m.regular_savings_paisa or 0),
                "debt_paisa": int(m.active_debt_paisa or 0),
                "share_capital_paisa": int(m.share_capital_paisa or 0),
            })

    tx_rows = []
    for e in entries:
        if e.entry_type not in {"DEPOSIT", "WITHDRAWAL", "LOAN_DISBURSEMENT", "LOAN_REPAYMENT"}:
            continue
        m = member_by_uuid.get(e.member_id) if e.member_id else None
        m_code = _member_code(e.member_id)
        g_code = _member_code(e.guarantor_member_id) if e.guarantor_member_id else None
        ch = "CONNECT_IPS" if e.channel == "CONNECTIPS" else e.channel
        ts = (
            (e.created_at + timedelta(hours=5, minutes=45)).strftime("%b %d, %I:%M %p NST")
            if e.created_at
            else e.business_date.isoformat()
        )
        tx_rows.append({
            "id": e.transaction_id,
            "coop_slug": coop.slug,
            "timestamp": ts,
            "member_id": m_code,
            "member_name": (m.full_name_en or m.full_name) if m else m_code,
            "transaction_type": e.entry_type,
            "payment_channel": ch,
            "amount_paisa": int(e.amount_paisa),
            "reference_no": e.reference_no,
            "purpose": e.purpose,
            "guarantor_role": e.guarantor_role or "NONE",
            "guarantor_member_id": g_code,
            "interest_spread_pct": float(e.interest_spread_pct) if e.interest_spread_pct is not None else None,
            "tenure_months": e.tenure_months,
            "collateral_type": e.collateral_type or "NONE",
            "status": "COMMITTED",
        })

    return {
        "coop": {
            "coop_id": str(coop.coop_id),
            "slug": coop.slug,
            "total_deposits_paisa": deposits,
            "primary_capital_paisa": int(coop.primary_capital_paisa or 0),
            "liquid_reserve_paisa": reserve,
            "liquidity_pct": liquidity_pct,
            "npl_pct": float(coop.npl_pct) if coop.npl_pct is not None else 0.0,
            "merkle_root": anchor.merkle_root_hex if anchor else None,
            "merkle_date": anchor.batch_date.isoformat() if anchor else None,
            "day_end_closed_date": closed_date.isoformat() if closed_date else None,
            "next_open_business_date": next_open_date.isoformat(),
        },
        "total_ledger_count": total_ledger_count,
        "members": member_rows,
        "ledger_entries": tx_rows,
    }


@router.post("/validate")
async def validate(
    payload: Tx,
    user: dict = Depends(require_roles(["TELLER", "MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    await set_tenant_context(db, user["coop_id"])
    transaction = payload.model_dump()
    await _ensure_unique_voucher(db, payload.reference_no)
    policy = await validate_transaction(transaction, user, db)
    if not policy["valid"]:
        return JSONResponse(status_code=422, content=_blocked_response(policy))
    return {"valid": True, "rules_checked": policy["rules_checked"]}


@router.post("/commit")
async def commit(
    payload: Tx,
    background_tasks: BackgroundTasks,
    user: dict = Depends(require_roles(["TELLER", "MANAGER", "AAMA_ADMIN"])),
    db: AsyncSession = Depends(get_db),
):
    if payload.entry_type == "ASC_VERDICT":
        raise HTTPException(
            422, "ASC verdicts must be submitted through the signed ASC verdict endpoint"
        )
    if payload.entry_type == "LOAN_DISBURSEMENT" and user["role"] == "TELLER":
        raise HTTPException(403, "TELLER cannot commit LOAN_DISBURSEMENT")
    await set_tenant_context(db, user["coop_id"])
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
    await db.commit()
    if payload.entry_type in {"LOAN_DISBURSEMENT", "LOAN_REPAYMENT"}:
        background_tasks.add_task(run_tier2_scan, str(user["coop_id"]), result["ledger_id"])
    return result
