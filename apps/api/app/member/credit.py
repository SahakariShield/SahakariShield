"""Explainable behavioral micro-credit eligibility indicator."""
from datetime import date, datetime, timezone
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rls import set_tenant_context
from app.models import Loan, LoanRepayment, Member

MINIMUM_OBLIGATIONS = 3
ELIGIBILITY_THRESHOLD = 70


async def get_credit_eligibility(user: dict[str, Any], db: AsyncSession) -> dict[str, Any]:
    member_id = user.get("member_id")
    if member_id is None:
        raise HTTPException(403, "This user is not linked to a cooperative member")
    await set_tenant_context(db, user["coop_id"])
    member = (
        await db.execute(
            select(Member).where(
                Member.member_id == member_id, Member.coop_id == user["coop_id"]
            )
        )
    ).scalar_one_or_none()
    if member is None:
        raise HTTPException(403, "Linked member does not belong to this cooperative")
    loans = (
        await db.execute(
            select(Loan.loan_id).where(
                Loan.coop_id == user["coop_id"], Loan.borrower_id == member_id
            )
        )
    ).scalars().all()
    repayments = (
        await db.execute(
            select(LoanRepayment).where(
                LoanRepayment.coop_id == user["coop_id"],
                LoanRepayment.loan_id.in_(loans),
                LoanRepayment.due_date <= date.today(),
            )
        )
    ).scalars().all() if loans else []
    paid = [row for row in repayments if row.paid_at is not None]
    timely = [
        row
        for row in paid
        if row.paid_at.date() <= row.due_date
    ]
    repayment_rate = len(timely) / len(repayments) if repayments else 0.0
    joined = member.joined_at
    now = datetime.now(timezone.utc)
    if joined.tzinfo is None:
        joined = joined.replace(tzinfo=timezone.utc)
    tenure_days = max(0, (now - joined).days)
    tenure_points = min(20, tenure_days * 20 // 730)
    score = round(repayment_rate * 80 + tenure_points)
    eligible = len(repayments) >= MINIMUM_OBLIGATIONS and score >= ELIGIBILITY_THRESHOLD
    return {
        "member_id": str(member_id),
        "eligible": eligible,
        "behavior_score": score,
        "score_scale": 100,
        "eligibility_threshold": ELIGIBILITY_THRESHOLD,
        "due_obligations": len(repayments),
        "timely_repayments": len(timely),
        "repayment_rate": round(repayment_rate, 4),
        "tenure_days": tenure_days,
        "decision": (
            "ELIGIBLE_FOR_REVIEW"
            if eligible
            else "INSUFFICIENT_HISTORY"
            if len(repayments) < MINIMUM_OBLIGATIONS
            else "BELOW_BEHAVIOR_THRESHOLD"
        ),
        "note": "Eligibility is an advisory indicator, not an automated credit approval.",
    }
