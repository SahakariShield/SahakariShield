"""Append-only, tenant-scoped ledger writes."""
import hashlib
from datetime import datetime, timezone
from typing import Any
from uuid import UUID, uuid4

import rfc8785
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rls import set_tenant_context
from app.models import Cooperative, LedgerEntry, Loan, User
from app.policy.engine import validate_transaction


async def append_entry(
    transaction: dict[str, Any], user: dict[str, Any], db: AsyncSession
) -> dict[str, Any]:
    coop_id: UUID = user["coop_id"]
    await set_tenant_context(db, coop_id)
    policy = await validate_transaction(transaction, user, db)
    if not policy["valid"]:
        raise HTTPException(422, detail={"message": "Transaction blocked by policy", **policy})

    payload = dict(transaction.get("payload") or {})
    try:
        maker_id = UUID(str(payload["maker_user_id"]))
    except (KeyError, TypeError, ValueError):
        raise HTTPException(422, "payload.maker_user_id is required")
    checker_id = user["user_id"]
    if maker_id == checker_id and transaction["entry_type"] != "ASC_VERDICT":
        raise HTTPException(422, "Maker and checker must differ")
    maker = (
        await db.execute(
            select(User).where(User.user_id == maker_id, User.coop_id == coop_id)
        )
    ).scalar_one_or_none()
    if maker is None:
        raise HTTPException(422, "Maker must be a user in this cooperative")

    coop = (
        await db.execute(
            select(Cooperative).where(Cooperative.coop_id == coop_id).with_for_update()
        )
    ).scalar_one()
    business_date = transaction.get("business_date") or datetime.now(timezone.utc).date()
    if coop.day_end_closed_date and business_date <= coop.day_end_closed_date:
        raise HTTPException(409, "Business date is already closed")

    last = (
        await db.execute(
            select(LedgerEntry)
            .where(LedgerEntry.coop_id == coop_id)
            .order_by(LedgerEntry.seq_no.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    ledger_id = uuid4()
    amount_paisa = int(transaction["amount_paisa"])
    entry_type = transaction["entry_type"]
    if entry_type == "ASC_VERDICT":
        amount_paisa = 0
    elif amount_paisa <= 0:
        raise HTTPException(422, "amount_paisa must be positive")
    member_id = transaction.get("member_id")
    if member_id is not None:
        member_id = UUID(str(member_id))

    material = {
        "ledger_id": str(ledger_id),
        "coop_id": str(coop_id),
        "seq_no": (last.seq_no + 1) if last else 1,
        "business_date": business_date.isoformat(),
        "entry_type": entry_type,
        "channel": transaction["channel"],
        "member_id": str(member_id) if member_id else None,
        "amount_paisa": amount_paisa,
        "maker_user_id": str(maker_id),
        "checker_user_id": str(checker_id),
        "payload_json": payload,
        "prev_hash": last.entry_hash if last else None,
    }
    entry_hash = hashlib.sha256(rfc8785.dumps(material)).hexdigest()
    entry = LedgerEntry(
        ledger_id=ledger_id,
        coop_id=coop_id,
        seq_no=material["seq_no"],
        business_date=business_date,
        entry_type=entry_type,
        channel=transaction["channel"],
        member_id=member_id,
        amount_paisa=amount_paisa,
        maker_user_id=maker_id,
        checker_user_id=checker_id,
        payload_json=payload,
        prev_hash=material["prev_hash"],
        entry_hash=entry_hash,
    )
    db.add(entry)

    if entry_type == "LOAN_DISBURSEMENT":
        if not member_id:
            raise HTTPException(422, "Loan disbursement requires member_id")
        try:
            guarantors = [UUID(str(value)) for value in payload.get("guarantor_ids", [])]
            sector = str(payload["sector"])
            interest_rate_bps = int(payload["interest_rate_bps"])
            disbursed_at = datetime.now(timezone.utc)
        except (KeyError, TypeError, ValueError):
            raise HTTPException(
                422, "Loan disbursement requires sector and integer interest_rate_bps"
            )
        if not sector or interest_rate_bps < 0 or len(guarantors) > 2:
            raise HTTPException(422, "Invalid loan terms")
        db.add(
            Loan(
                coop_id=coop_id,
                borrower_id=member_id,
                principal_paisa=amount_paisa,
                interest_rate_bps=interest_rate_bps,
                sector=sector,
                is_secured=bool(payload.get("is_secured", False)),
                collateral_parcel_id=payload.get("collateral_parcel_id"),
                ltv_bps=payload.get("ltv_bps"),
                guarantor_1_id=guarantors[0] if guarantors else None,
                guarantor_2_id=guarantors[1] if len(guarantors) > 1 else None,
                disbursed_at=disbursed_at,
            )
        )

    await db.flush()
    return {
        "ledger_id": str(ledger_id),
        "seq_no": entry.seq_no,
        "entry_hash": entry_hash,
        "prev_hash": entry.prev_hash,
        "policy": policy,
    }
