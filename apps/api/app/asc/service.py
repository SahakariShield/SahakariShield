"""Tenant-scoped ASC queues, digest, collusion graph, and signed verdicts."""
import base64
import hashlib
import os
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID

import networkx as nx
import rfc8785
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rls import set_tenant_context
from app.ledger.service import append_entry
from app.models import BankStatementRow, ComplianceAlert, Loan, Member


async def get_alert_queue(user: dict[str, Any], db: AsyncSession) -> list[dict[str, Any]]:
    await set_tenant_context(db, user["coop_id"])
    alerts = (
        await db.execute(
            select(ComplianceAlert)
            .where(ComplianceAlert.coop_id == user["coop_id"])
            .order_by(ComplianceAlert.created_at.desc(), ComplianceAlert.alert_id)
            .limit(200)
        )
    ).scalars().all()
    results: list[dict[str, Any]] = []
    for alert in alerts:
        explanation = alert.explanation_jsonb or {}
        ml = explanation.get("ml_explanation") or {}
        drivers = ml.get("drivers") or []
        cluster = explanation.get("collusion_cluster") or {}
        reasons = [str(driver.get("summary", driver.get("feature", "Behavioural deviation"))) for driver in drivers]
        if cluster:
            reasons.append("Linked-member / collateral / guarantor collusion pattern requires review.")
        if not reasons:
            reasons.append(str(explanation.get("triage_reason", "AI risk indicator requires human review.")))
        status_action = {
            "CLEARED": "CLEARED_WITH_EVIDENCE",
            "ESCALATED": "ESCALATE_BOARD_FREEZE_AND_EGM",
            "FRAUD_CONFIRMED": "CONFIRM_FRAUD_GENERATE_GOAML_STR",
        }.get(alert.status)
        results.append({
            "alert_id": str(alert.alert_id),
            "source_tier": alert.source_tier,
            "risk_score": int(float(alert.risk_score)),
            "triage_band": alert.triage_band,
            "status": alert.status,
            "linked_ledger_ids": [str(value) for value in alert.linked_ledger_ids],
            "explanation": explanation,
            "created_at": alert.created_at.isoformat(),
            "member_id": ml.get("borrower_id"),
            "member_name": explanation.get("member_name", "Member record"),
            "amount_paisa": int(explanation.get("amount_paisa", 0)),
            "alert_code": explanation.get("alert_code", "AI_RISK_INDICATOR"),
            "drivers": reasons,
            "model_version": explanation.get("model_version", "unknown"),
            "scanned_at": explanation.get("scanned_at"),
            "verdict_action": status_action,
            "verdict_ledger_id": str(alert.verdict_ledger_id) if alert.verdict_ledger_id else None,
        })
    return results


async def build_collusion_graph(user: dict[str, Any], db: AsyncSession) -> dict[str, Any]:
    await set_tenant_context(db, user["coop_id"])
    members = (
        await db.execute(select(Member).where(Member.coop_id == user["coop_id"]))
    ).scalars().all()
    loans = (
        await db.execute(select(Loan).where(Loan.coop_id == user["coop_id"]))
    ).scalars().all()
    graph = nx.Graph()
    for member in members:
        graph.add_node(
            str(member.member_id),
            is_director=member.is_director,
            is_ceo=member.is_ceo,
        )
    for attribute, reason in (("household_id", "shared_household"), ("phone_hash", "shared_phone")):
        groups: dict[str, list[str]] = {}
        for member in members:
            key = getattr(member, attribute)
            if key:
                groups.setdefault(key, []).append(str(member.member_id))
        for group in groups.values():
            for index, first in enumerate(group):
                for second in group[index + 1 :]:
                    _add_edge(graph, first, second, reason)
    collateral_groups: dict[str, list[str]] = {}
    for loan in loans:
        if loan.collateral_parcel_id:
            collateral_groups.setdefault(loan.collateral_parcel_id, []).append(
                str(loan.borrower_id)
            )
        for guarantor_id in (loan.guarantor_1_id, loan.guarantor_2_id):
            if guarantor_id:
                _add_edge(graph, str(loan.borrower_id), str(guarantor_id), "shared_guarantor")
    for group in collateral_groups.values():
        for index, first in enumerate(group):
            for second in group[index + 1 :]:
                _add_edge(graph, first, second, "shared_collateral")

    components = [
        sorted(component)
        for component in nx.connected_components(graph)
        if len(component) > 1
    ]
    return {
        "nodes": [{"member_id": member_id, **data} for member_id, data in graph.nodes(data=True)],
        "edges": [
            {"source": first, "target": second, "reasons": sorted(data["reasons"])}
            for first, second, data in graph.edges(data=True)
        ],
        "components": components,
    }


def _add_edge(graph: nx.Graph, first: str, second: str, reason: str) -> None:
    if first == second or first not in graph or second not in graph:
        return
    if graph.has_edge(first, second):
        graph[first][second]["reasons"].add(reason)
    else:
        graph.add_edge(first, second, reasons={reason})


async def get_weekly_digest(user: dict[str, Any], db: AsyncSession) -> dict[str, Any]:
    await set_tenant_context(db, user["coop_id"])
    since = datetime.now(timezone.utc) - timedelta(days=7)
    alerts = (
        await db.execute(
            select(ComplianceAlert).where(
                ComplianceAlert.coop_id == user["coop_id"],
                ComplianceAlert.created_at >= since,
            )
        )
    ).scalars().all()
    by_band: dict[str, int] = {}
    by_status: dict[str, int] = {}
    for alert in alerts:
        by_band[alert.triage_band] = by_band.get(alert.triage_band, 0) + 1
        by_status[alert.status] = by_status.get(alert.status, 0) + 1
    now = datetime.now(timezone.utc)
    return {
        "period_start": since.isoformat(),
        "period_end": now.isoformat(),
        "total_alerts": len(alerts),
        "by_triage_band": by_band,
        "by_status": by_status,
    }


async def sign_and_seal_verdict(
    alert_id: UUID, verdict: dict[str, str], user: dict[str, Any], db: AsyncSession
) -> dict[str, Any]:
    await set_tenant_context(db, user["coop_id"])
    alert = (
        await db.execute(
            select(ComplianceAlert).where(
                ComplianceAlert.alert_id == alert_id,
                ComplianceAlert.coop_id == user["coop_id"],
            ).with_for_update()
        )
    ).scalar_one_or_none()
    if alert is None:
        raise HTTPException(404, "Alert not found")
    if alert.status != "OPEN":
        raise HTTPException(409, "Alert already has a verdict")

    key_pem = os.getenv("ASC_ED25519_PRIVATE_KEY")
    if not key_pem:
        raise HTTPException(503, "ASC_ED25519_PRIVATE_KEY is required to sign verdicts")
    try:
        private_key = serialization.load_pem_private_key(key_pem.encode("utf-8"), password=None)
    except (ValueError, TypeError):
        raise HTTPException(503, "ASC_ED25519_PRIVATE_KEY must be an unencrypted PEM private key")
    if not isinstance(private_key, Ed25519PrivateKey):
        raise HTTPException(503, "ASC_ED25519_PRIVATE_KEY must contain an Ed25519 key")

    signed_at = datetime.now(timezone.utc).isoformat()
    signed_material = {
        "alert_id": str(alert.alert_id),
        "coop_id": str(user["coop_id"]),
        "verdict": verdict["verdict"],
        "rationale": verdict["rationale"],
        "signed_by": str(user["user_id"]),
        "signed_at": signed_at,
    }
    signature = private_key.sign(rfc8785.dumps(signed_material))
    signature_b64 = base64.b64encode(signature).decode("ascii")
    proof_hash = hashlib.sha256(rfc8785.dumps(signed_material)).hexdigest()
    result = await append_entry(
        {
            "entry_type": "ASC_VERDICT",
            "channel": "INTERNAL",
            "amount_paisa": 0,
            "member_id": None,
            "payload": {
                **signed_material,
                "signature_algorithm": "Ed25519",
                "signature_b64": signature_b64,
                "verdict_sha256": proof_hash,
                "maker_user_id": str(user["user_id"]),
            },
        },
        user,
        db,
    )
    alert.status = {
        "CLEARED_WITH_EVIDENCE": "CLEARED",
        "ESCALATE_BOARD_FREEZE_AND_EGM": "ESCALATED",
        "CONFIRM_FRAUD_GENERATE_GOAML_STR": "FRAUD_CONFIRMED",
    }[verdict["verdict"]]
    alert.verdict_ledger_id = UUID(result["ledger_id"])
    await db.flush()
    return {
        "alert_id": str(alert.alert_id),
        "status": alert.status,
        "ledger_id": result["ledger_id"],
        "verdict_sha256": proof_hash,
        "signature_algorithm": "Ed25519",
        "signature_b64": signature_b64,
    }


async def get_pre_deadline_sweep(user: dict[str, Any], db: AsyncSession) -> dict[str, Any]:
    """Read-only snapshot of unresolved items before a regulatory filing."""
    await set_tenant_context(db, user["coop_id"])
    alerts = (
        await db.execute(
            select(ComplianceAlert)
            .where(
                ComplianceAlert.coop_id == user["coop_id"],
                ComplianceAlert.status == "OPEN",
            )
            .order_by(ComplianceAlert.created_at.desc())
        )
    ).scalars().all()
    unmatched = (
        await db.execute(
            select(BankStatementRow).where(
                BankStatementRow.coop_id == user["coop_id"],
                BankStatementRow.matched_ledger_id.is_(None),
            )
        )
    ).scalars().all()
    graph = await build_collusion_graph(user, db)
    critical_debits = [
        {
            "bank_ref": row.bank_ref,
            "txn_date": row.txn_date.isoformat(),
            "amount_paisa": row.amount_paisa,
        }
        for row in unmatched
        if row.direction == "DEBIT" and row.amount_paisa > 1_000_000
    ]
    critical_alerts = [
        alert for alert in alerts if alert.triage_band.upper() == "CRITICAL"
    ]
    return {
        "as_of": datetime.now(timezone.utc).isoformat(),
        "read_only": True,
        "open_alert_count": len(alerts),
        "critical_alert_count": len(critical_alerts),
        "unmatched_bank_row_count": len(unmatched),
        "critical_unmatched_debits": critical_debits,
        "collusion_component_count": len(graph["components"]),
        "collusion_components": graph["components"],
        "requires_human_review": bool(
            alerts or unmatched or graph["components"]
        ),
        "note": "This is a deterministic review checklist, not a legal filing or automated verdict.",
    }
