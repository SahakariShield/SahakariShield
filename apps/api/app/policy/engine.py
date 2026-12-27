"""Deterministic Tier-1 statutory and tenant policy checks.

All monetary inputs and balances are integer paisa. No binary floating point is
used in compliance calculations.
"""
from decimal import Decimal, InvalidOperation
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Cooperative, Loan, Member, PolicyRule, User

SUPPORTED_RULES = {"SINGLE_OBLIGOR_CAP", "DIRECTOR_GUARANTOR_BAN"}
CASH_LIMIT_PAISA = 50_000_000
INTEREST_SPREAD_LIMIT = Decimal("6.00")
LIQUIDITY_FLOOR_BPS = 1_500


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
        (
            await db.execute(
                select(PolicyRule)
                .where(
                    (PolicyRule.applies_to_tenant_type.is_(None))
                    | (PolicyRule.applies_to_tenant_type == coop.tenant_type),
                    (PolicyRule.coop_id.is_(None)) | (PolicyRule.coop_id == coop_id),
                )
                .order_by(
                    (PolicyRule.coop_id == coop_id).desc(),
                    PolicyRule.created_at.desc(),
                    PolicyRule.version_tag.desc(),
                )
            )
        )
        .scalars()
        .all()
    )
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
    entry_type = str(transaction.get("entry_type", ""))
    amount = _positive_integer_amount(transaction.get("amount_paisa"))
    channel = str(transaction.get("channel") or transaction.get("payment_channel") or "").upper()
    member_id = transaction.get("member_id")
    member = None

    if entry_type != "ASC_VERDICT":
        if not member_id:
            violations.append({
                "rule_code": "MEMBER_NOT_IN_TENANT",
                "field": "member_id",
                "detail": "A valid cooperative member is required",
            })
        else:
            try:
                parsed_member_id = UUID(str(member_id))
            except (TypeError, ValueError):
                violations.append({
                    "rule_code": "MEMBER_NOT_IN_TENANT",
                    "field": "member_id",
                    "detail": "Invalid member_id",
                })
            else:
                member_query = select(Member).where(
                    Member.member_id == parsed_member_id,
                    Member.coop_id == coop_id,
                )
                if entry_type == "WITHDRAWAL":
                    member_query = member_query.with_for_update()
                member = (await db.execute(member_query)).scalar_one_or_none()
                if member is None:
                    violations.append({
                        "rule_code": "MEMBER_NOT_IN_TENANT",
                        "field": "member_id",
                        "detail": "Member does not belong to this cooperative",
                    })

    available_savings = (
        getattr(member, "regular_savings_paisa", None) if member is not None else None
    )
    if (
        entry_type == "WITHDRAWAL"
        and available_savings is not None
        and amount > int(available_savings)
    ):
        violations.append({
            "rule_code": "MEMBER_OVERDRAFT_BLOCK",
            "field": "amount_paisa",
            "actual": str(amount),
            "legal_limit": str(int(available_savings)),
            "law_citation": "Member savings balance / no-overdraft control",
            "detail": "Withdrawal amount exceeds the member's available savings balance.",
        })

    if channel == "CASH" and amount > CASH_LIMIT_PAISA:
        violations.append({
            "rule_code": "NRB_CASH_CAP",
            "field": "amount_paisa",
            "actual": str(amount),
            "legal_limit": str(CASH_LIMIT_PAISA),
            "law_citation": "NRB AML/CFT Cash Threshold Directive",
            "detail": "Cash transactions above NPR 5,00,000 must clear via bank transfer or ConnectIPS.",
        })

    if entry_type == "LOAN_DISBURSEMENT":
        if member is not None:
            cap_rule = active_by_code.get("SINGLE_OBLIGOR_CAP")
            if cap_rule:
                try:
                    cap_bps = int(cap_rule.params_jsonb["cap_bps"])
                except (KeyError, TypeError, ValueError):
                    raise HTTPException(503, "SINGLE_OBLIGOR_CAP rule is misconfigured")
                if not 0 < cap_bps <= 10_000:
                    raise HTTPException(
                        503, "SINGLE_OBLIGOR_CAP cap_bps must be between 1 and 10000"
                    )
                current_exposure = int(
                    (
                        await db.execute(
                            select(func.coalesce(func.sum(Loan.principal_paisa), 0)).where(
                                Loan.coop_id == coop_id,
                                Loan.borrower_id == member.member_id,
                            )
                        )
                    ).scalar_one()
                )
                proposed_exposure = current_exposure + amount
                if proposed_exposure * 10_000 > coop.primary_capital_paisa * cap_bps:
                    violations.append({
                        "rule_code": cap_rule.rule_code,
                        "field": "amount_paisa",
                        "actual": str(proposed_exposure),
                        "legal_limit": str(coop.primary_capital_paisa * cap_bps // 10_000),
                        "law_citation": "Cooperatives Act, Section 125",
                        "detail": "Proposed single-obligor exposure exceeds 15% of primary capital.",
                    })

        spread_value = transaction.get("interest_spread_pct")
        if spread_value is None:
            spread_value = (transaction.get("payload") or {}).get("interest_spread_pct")
        if spread_value is None:
            rate_bps = (transaction.get("payload") or {}).get("interest_rate_bps")
            if rate_bps is not None:
                try:
                    spread_value = Decimal(str(rate_bps)) / Decimal(100)
                except InvalidOperation:
                    spread_value = None
        if spread_value is None:
            violations.append({
                "rule_code": "INTEREST_SPREAD_REQUIRED",
                "field": "interest_spread_pct",
                "detail": "Loan disbursement requires interest_spread_pct.",
            })
        else:
            try:
                spread = Decimal(str(spread_value))
            except InvalidOperation:
                raise HTTPException(422, "interest_spread_pct must be a decimal percentage")
            if not spread.is_finite() or spread < 0 or spread > INTEREST_SPREAD_LIMIT:
                violations.append({
                    "rule_code": "INTEREST_SPREAD_CAP",
                    "field": "interest_spread_pct",
                    "actual": str(spread),
                    "legal_limit": "6.00",
                    "law_citation": "Cooperatives Act, Section 50(4)",
                    "detail": "Loan interest spread cannot exceed 6.00%.",
                })
        tenure = transaction.get("tenure_months")
        if tenure is None:
            tenure = (transaction.get("payload") or {}).get("tenure_months")
        if isinstance(tenure, bool) or not isinstance(tenure, int) or tenure <= 0:
            violations.append({
                "rule_code": "LOAN_TENURE_REQUIRED",
                "field": "tenure_months",
                "detail": "Loan disbursement requires a positive tenure_months value.",
            })

        guarantor_id = transaction.get("guarantor_member_id")
        payload = transaction.get("payload") or {}
        guarantor_ids = payload.get("guarantor_ids", [])
        if guarantor_id:
            guarantor_ids = [guarantor_id]
        if guarantor_ids:
            if not isinstance(guarantor_ids, list):
                raise HTTPException(422, "guarantor_member_id must identify one member")
            try:
                parsed_ids = [UUID(str(item)) for item in guarantor_ids]
            except (TypeError, ValueError):
                parsed_ids = []
                violations.append({
                    "rule_code": "GUARANTOR_NOT_IN_TENANT",
                    "field": "guarantor_member_id",
                    "detail": "Invalid guarantor member ID",
                })
            if member is not None and member.member_id in parsed_ids:
                violations.append({
                    "rule_code": "GUARANTOR_SELF_GUARANTEE",
                    "field": "guarantor_member_id",
                    "actual": str(member.member_id),
                    "legal_limit": "Independent non-borrower member",
                    "law_citation": "Cooperatives Act, 2017 — Independent Guarantor Rule",
                    "detail": "A borrower cannot guarantee their own loan.",
                })
            guarantors = (
                (
                    await db.execute(
                        select(Member).where(
                            Member.coop_id == coop_id,
                            Member.member_id.in_(parsed_ids),
                        )
                    )
                ).scalars().all()
                if parsed_ids
                else []
            )
            if len(guarantors) != len(set(parsed_ids)):
                violations.append({
                    "rule_code": "GUARANTOR_NOT_IN_TENANT",
                    "field": "guarantor_member_id",
                    "detail": "Every guarantor must belong to this cooperative.",
                })
            director_ids = {g.member_id for g in guarantors if getattr(g, "is_director", False)}
            director_users = (
                (
                    await db.execute(
                        select(User).where(
                            User.coop_id == coop_id,
                            User.member_id.in_(parsed_ids),
                            User.role == "BOARD_DIRECTOR",
                        )
                    )
                ).scalars().all()
                if parsed_ids
                else []
            )
            director_ids.update(u.member_id for u in director_users if u.member_id)
            if director_ids:
                violations.append({
                    "rule_code": "DIRECTOR_GUARANTOR_BAN",
                    "field": "guarantor_member_id",
                    "actual": "BOARD_DIRECTOR",
                    "legal_limit": "Non-Director Member Only",
                    "law_citation": "Cooperatives Act, 2017 — Sec. 46 & NCRA Ch. 7 para 1.6",
                    "detail": "A BOARD_DIRECTOR cannot guarantee a loan.",
                })

    # Calculate the post-transaction statutory liquidity ratio using integer
    # arithmetic. These columns are present after migration 0003.
    deposits = getattr(coop, "total_deposits_paisa", None)
    reserve = getattr(coop, "liquid_reserve_paisa", None)
    if (
        getattr(coop, "tenant_type", "SACCOS") == "SACCOS"
        and deposits is not None
        and reserve is not None
        and entry_type in {"DEPOSIT", "WITHDRAWAL", "LOAN_DISBURSEMENT"}
    ):
        post_deposits = int(deposits)
        post_reserve = int(reserve)
        if entry_type == "DEPOSIT":
            post_deposits += amount
            post_reserve += amount
        elif entry_type == "WITHDRAWAL":
            post_deposits -= amount
            post_reserve -= amount
        else:
            post_reserve -= amount
        if post_deposits < 0 or post_reserve < 0 or (
            post_deposits > 0 and post_reserve * 10_000 < post_deposits * LIQUIDITY_FLOOR_BPS
        ):
            violations.append({
                "rule_code": "LIQUIDITY_FLOOR",
                "field": "liquid_reserve_paisa",
                "actual": str(post_reserve),
                "legal_limit": str((post_deposits * LIQUIDITY_FLOOR_BPS + 9_999) // 10_000),
                "law_citation": "Cooperatives Act, Section 73",
                "detail": "Post-transaction liquid reserves must remain at least 15% of deposits.",
            })

    return {
        "valid": not violations,
        "violations": violations,
        "rules_checked": sorted(active_by_code),
    }


def _positive_integer_amount(value: Any) -> int:
    if isinstance(value, bool):
        raise HTTPException(422, "amount_paisa must be a positive integer")
    try:
        amount = int(value)
    except (TypeError, ValueError):
        raise HTTPException(422, "amount_paisa must be a positive integer")
    if str(amount) != str(value) or amount <= 0:
        raise HTTPException(422, "amount_paisa must be a positive integer")
    return amount
