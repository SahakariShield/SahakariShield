"""Isolated async Tier-2 worker invoked after ledger commit.

Accepts ONLY primitive strings `(coop_id, ledger_id)`, resolves the organization's
isolated database in production, and uses the shared development database only
for legacy local seed data. Tenant RLS is set on every worker session.
"""

from __future__ import annotations

import json
import os
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import AsyncSessionLocal
from app.core.rls import set_tenant_context
from app.core.tenant_db import organization_session, resolve_organization
from app.intelligence.collusion_graph import CollusionGraphResult, build_collusion_graph
from app.intelligence.features import (
    LoanRecord,
    MemberRecord,
    RepaymentRecord,
    extract_loan_features,
)
from app.intelligence.isolation_forest import Tier2IsolationForest
from app.intelligence.triage import route_triage


@asynccontextmanager
async def _tier2_session(coop_id: str):
    """Use the registered tenant DB; allow the shared DB only for local development."""
    organization = await resolve_organization(coop_id)
    if organization is not None:
        async with organization_session(coop_id) as session:
            yield session
        return

    if os.getenv("APP_ENV", "development").lower() == "production":
        raise RuntimeError("Tier-2 scan refused: cooperative has no active tenant database")

    async with AsyncSessionLocal() as session:
        await set_tenant_context(session, UUID(coop_id))
        yield session


async def _load_coop_snapshot(
    session: AsyncSession,
    coop_id: str,
) -> tuple[int, list[MemberRecord], list[LoanRecord], list[RepaymentRecord]]:
    """Loads cooperative capital, members, loans, and repayments under active tenant RLS."""
    await session.execute(
        text("SELECT set_config('app.current_tenant_id', :tid, true)"),
        {"tid": str(coop_id)},
    )

    coop_row = (
        await session.execute(
            text(
                "SELECT primary_capital_paisa FROM cooperatives WHERE coop_id = :cid"
            ),
            {"cid": coop_id},
        )
    ).mappings().first()
    if coop_row is None:
        return 0, [], [], []

    primary_capital_paisa = int(coop_row["primary_capital_paisa"])

    member_rows = (
        await session.execute(
            text(
                """
                SELECT member_id, full_name, household_id, phone_hash,
                       bank_acct_hash, is_director, is_ceo
                FROM members
                WHERE coop_id = :cid
                """
            ),
            {"cid": coop_id},
        )
    ).mappings().all()
    members = [
        MemberRecord(
            member_id=str(r["member_id"]),
            full_name=str(r["full_name"] or ""),
            household_id=str(r["household_id"]) if r["household_id"] else None,
            phone_hash=str(r["phone_hash"]) if r["phone_hash"] else None,
            bank_acct_hash=str(r["bank_acct_hash"]) if r["bank_acct_hash"] else None,
            is_director=bool(r["is_director"]),
            is_ceo=bool(r["is_ceo"]),
        )
        for r in member_rows
    ]

    loan_rows = (
        await session.execute(
            text(
                """
                SELECT l.loan_id, l.borrower_id, l.principal_paisa, l.is_secured,
                       l.collateral_parcel_id, l.guarantor_1_id, l.guarantor_2_id,
                       l.disbursed_at,
                       COALESCE(le.channel, 'CASH') AS channel,
                       le.ledger_id
                FROM loans l
                LEFT JOIN ledger_entries le
                  ON le.coop_id = l.coop_id
                 AND le.member_id = l.borrower_id
                 AND le.entry_type = 'LOAN_DISBURSEMENT'
                 AND le.amount_paisa = l.principal_paisa
                WHERE l.coop_id = :cid
                """
            ),
            {"cid": coop_id},
        )
    ).mappings().all()

    seen_loans: set[str] = set()
    loans: list[LoanRecord] = []
    for r in loan_rows:
        lid = str(r["loan_id"])
        if lid in seen_loans:
            continue
        seen_loans.add(lid)
        disbursed = r["disbursed_at"]
        if isinstance(disbursed, str):
            disbursed = datetime.fromisoformat(disbursed)
        if disbursed.tzinfo is None:
            disbursed = disbursed.replace(tzinfo=timezone.utc)
        loans.append(
            LoanRecord(
                loan_id=lid,
                borrower_id=str(r["borrower_id"]),
                principal_paisa=int(r["principal_paisa"]),
                is_secured=bool(r["is_secured"]),
                disbursed_at=disbursed,
                channel=str(r["channel"] or "CASH"),
                collateral_parcel_id=(
                    str(r["collateral_parcel_id"]) if r["collateral_parcel_id"] else None
                ),
                guarantor_1_id=str(r["guarantor_1_id"]) if r["guarantor_1_id"] else None,
                guarantor_2_id=str(r["guarantor_2_id"]) if r["guarantor_2_id"] else None,
                ledger_id=str(r["ledger_id"]) if r["ledger_id"] else None,
            )
        )

    rep_rows = (
        await session.execute(
            text(
                """
                SELECT lr.repayment_id, lr.loan_id, lr.due_date, lr.paid_at
                FROM loan_repayments lr
                INNER JOIN loans l ON l.loan_id = lr.loan_id
                WHERE l.coop_id = :cid
                """
            ),
            {"cid": coop_id},
        )
    ).mappings().all()
    repayments = [
        RepaymentRecord(
            repayment_id=str(r["repayment_id"]),
            loan_id=str(r["loan_id"]),
            due_date=r["due_date"],
            paid_at=r["paid_at"],
        )
        for r in rep_rows
    ]

    return primary_capital_paisa, members, loans, repayments


async def get_coop_collusion_graph(
    session: AsyncSession,
    coop_id: str,
) -> dict[str, Any]:
    """Helper for Member 4's `GET /api/v1/asc/collusion-graph` router."""
    primary_capital_paisa, members, loans, _ = await _load_coop_snapshot(session, coop_id)
    result: CollusionGraphResult = build_collusion_graph(
        members=members,
        loans=loans,
        primary_capital_paisa=primary_capital_paisa,
    )
    return result.to_react_flow_json()


async def run_tier2_scan(coop_id: str, ledger_id: str | None = None) -> dict[str, Any] | None:
    """Scan a committed loan or the full existing cooperative loan portfolio; called after `append_entry` commits."""
    async with _tier2_session(coop_id) as session:
        primary_capital_paisa, members, loans, repayments = await _load_coop_snapshot(
            session, coop_id
        )
        if not loans:
            return None

        members_by_id = {m.member_id: m for m in members}
        vectors = extract_loan_features(
            loans=loans,
            members_by_id=members_by_id,
            repayments=repayments,
            primary_capital_paisa=primary_capital_paisa,
        )

        detector = Tier2IsolationForest(
            n_estimators=200,
            contamination=0.04,
            random_state=2027,
        )
        scores = detector.fit_and_score(vectors)
        graph_result = build_collusion_graph(
            members=members,
            loans=loans,
            primary_capital_paisa=primary_capital_paisa,
        )

        # A scheduled/manual portfolio scan evaluates every loan. A post-commit
        # scan evaluates only the loan tied to the committed ledger entry.
        target_scores = (
            [s for s in scores if s.ledger_id == str(ledger_id)]
            if ledger_id
            else scores
        )
        if ledger_id and not target_scores:
            return {"triage_band": "SILENT", "risk_score": 0, "reason": "No loan matched the committed ledger entry."}

        member_names = {m.member_id: m.full_name for m in members}
        persisted: list[dict[str, Any]] = []
        for target_score in target_scores:
            matching_breach = next(
                (c for c in graph_result.breach_clusters if target_score.borrower_id in c.member_ids),
                None,
            )
            decision = route_triage(
                risk_score=target_score.risk_score,
                has_collusion_breach=matching_breach is not None,
            )
            if not decision.should_persist_alert:
                continue

            # Idempotency: a repeated scan must not create duplicate open flags
            # for the same loan. Existing verdict history remains untouched.
            existing_alert = (await session.execute(
                text("""
                    SELECT alert_id FROM compliance_alerts
                    WHERE coop_id = :coop_id
                      AND source_tier LIKE 'TIER2_%'
                      AND explanation_jsonb #>> '{ml_explanation,loan_id}' = :loan_id
                    LIMIT 1
                """),
                {"coop_id": coop_id, "loan_id": target_score.loan_id},
            )).first()
            if existing_alert:
                continue

            loan = next((item for item in loans if item.loan_id == target_score.loan_id), None)
            if loan is None:
                continue
            alert_id = str(uuid.uuid4())
            explanation: dict[str, Any] = {
                "alert_code": matching_breach.alert_code if matching_breach is not None else "TIER2_BEHAVIORAL_ANOMALY",
                "triage_reason": decision.reason,
                "auto_freeze": False,
                "finding_type": "AI_RISK_INDICATOR_NOT_FRAUD_VERDICT",
                "model_version": "sahakari-isolation-forest-v1.1.0",
                "scanned_at": datetime.now(timezone.utc).isoformat(),
                "member_name": member_names.get(target_score.borrower_id, "Unknown member"),
                "amount_paisa": loan.principal_paisa,
                "ml_explanation": target_score.to_explanation_json(),
                "collusion_cluster": matching_breach.to_dict() if matching_breach is not None else None,
            }
            linked_ids = [UUID(target_score.ledger_id)] if target_score.ledger_id else []
            await session.execute(
                text("""
                    INSERT INTO compliance_alerts (
                        alert_id, coop_id, source_tier, risk_score, triage_band,
                        linked_ledger_ids, explanation_jsonb, status, verdict_ledger_id
                    ) VALUES (
                        :alert_id, :coop_id, :source_tier, :risk_score, :triage_band,
                        :linked_ledger_ids, CAST(:explanation_jsonb AS jsonb), 'OPEN', NULL
                    )
                """),
                {
                    "alert_id": alert_id,
                    "coop_id": coop_id,
                    "source_tier": "TIER2_COLLUSION_GRAPH" if matching_breach is not None else "TIER2_ISOLATION_FOREST",
                    "risk_score": decision.risk_score,
                    "triage_band": decision.band,
                    "linked_ledger_ids": linked_ids,
                    "explanation_jsonb": json.dumps(explanation),
                },
            )
            persisted.append({"alert_id": alert_id, "loan_id": target_score.loan_id,
                              "triage_band": decision.band, "risk_score": decision.risk_score,
                              "has_collusion_breach": matching_breach is not None})

        if persisted:
            await session.commit()
        return {"scanned_loans": len(target_scores), "created_alerts": persisted,
                "created_count": len(persisted), "auto_freeze": False}
