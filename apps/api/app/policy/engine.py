"""Synchronous, deterministic Tier-1 transaction checks."""
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Cooperative, Loan, Member, PolicyRule

SUPPORTED_RULES = {"SINGLE_OBLIGOR_CAP", "DIRECTOR_GUARANTOR_BAN"}


async def validate_transaction(
    transaction: dict[str, Any], user: dict[str, Any], db: AsyncSession
) -> dict[str, Any]:
    coop_id = user["coop_id"]
    coop = (
        await db.execute(select(Cooperative).where(Cooperative.coop_id == coop_id))
    ).scalar_one_or_none()
    if coop is None:
        raise HTTPException(404, "Cooperative not found")

    rules = (
        await db.execute(
            select(PolicyRule)
            .where(
                PolicyRule.applies_to_tenant_type.in_([None, coop.tenant_type]),
                (PolicyRule.coop_id.is_(None)) | (PolicyRule.coop_id == coop_id),
            )
            .order_by(PolicyRule.created_at.desc())
        )
    ).scalars().all()
    active_by_code: dict[str, PolicyRule] = {}
    for rule in rules:
        if rule.rule_code not in SUPPORTED_RULES:
            if rule.severity.upper() == "BLOCK":
                raise HTTPException(
                    503, f"Configured blocking rule is unsupported: {rule.rule_code}"
                )
            continue
        active_by_code.setdefault(rule.rule_code, rule)

    violations: list[dict[str, str]] = []
    member_id = transaction.get("member_id")
    member = None
    if member_id:
        try:
            member_id = UUID(str(member_id))
        except ValueError:
            violations.append({"rule_code": "MEMBER_NOT_IN_TENANT", "detail": "Invalid member_id"})
        else:
            member = (
                await db.execute(
                    select(Member).where(
                        Member.member_id == member_id, Member.coop_id == coop_id
                    )
                )
            ).scalar_one_or_none()
            if member is None:
                violations.append(
                    {"rule_code": "MEMBER_NOT_IN_TENANT", "detail": "Member does not belong to this cooperative"}
                )

    if transaction.get("entry_type") == "LOAN_DISBURSEMENT":
        if member is None:
            if not any(v["rule_code"] == "MEMBER_NOT_IN_TENANT" for v in violations):
                violations.append(
                    {"rule_code": "BORROWER_REQUIRED", "detail": "Loan disbursement requires a cooperative member"}
                )
        else:
            cap_rule = active_by_code.get("SINGLE_OBLIGOR_CAP")
            if cap_rule:
                try:
                    cap_bps = int(cap_rule.params_jsonb["cap_bps"])
                except (KeyError, TypeError, ValueError):
                    raise HTTPException(503, "SINGLE_OBLIGOR_CAP rule is misconfigured")
                if not 0 < cap_bps <= 10_000:
                    raise HTTPException(503, "SINGLE_OBLIGOR_CAP cap_bps must be between 1 and 10000")
                current_exposure = int(
                    (
                        await db.execute(
                            select(func.coalesce(func.sum(Loan.principal_paisa), 0)).where(
                                Loan.coop_id == coop_id, Loan.borrower_id == member.member_id
                            )
                        )
                    ).scalar_one()
                )
                proposed_exposure = current_exposure + int(transaction["amount_paisa"])
                if proposed_exposure * 10_000 > coop.primary_capital_paisa * cap_bps:
                    violations.append(
                        {
                            "rule_code": cap_rule.rule_code,
                            "detail": "Proposed single-obligor exposure exceeds the configured capital cap",
                        }
                    )

        guarantor_ids = transaction.get("payload", {}).get("guarantor_ids", [])
        director_rule = active_by_code.get("DIRECTOR_GUARANTOR_BAN")
        if director_rule and guarantor_ids:
            if not isinstance(guarantor_ids, list):
                raise HTTPException(422, "payload.guarantor_ids must be a list")
            try:
                parsed_ids = [UUID(str(item)) for item in guarantor_ids]
            except ValueError:
                violations.append(
                    {"rule_code": "GUARANTOR_NOT_IN_TENANT", "detail": "Invalid guarantor id"}
                )
                parsed_ids = []
            guarantors = (
                await db.execute(
                    select(Member).where(
                        Member.coop_id == coop_id, Member.member_id.in_(parsed_ids)
                    )
                )
            ).scalars().all() if parsed_ids else []
            if len(guarantors) != len(set(parsed_ids)):
                violations.append(
                    {"rule_code": "GUARANTOR_NOT_IN_TENANT", "detail": "Every guarantor must belong to this cooperative"}
                )
            if any(guarantor.is_director for guarantor in guarantors):
                violations.append(
                    {
                        "rule_code": director_rule.rule_code,
                        "detail": "A director cannot guarantee a loan",
                    }
                )

    return {
        "valid": not violations,
        "violations": violations,
        "rules_checked": sorted(active_by_code),
    }
