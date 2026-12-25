"""3-Band Human-in-the-Loop Triage Router (Never auto-freezes funds)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

TriageBand = Literal["SILENT", "DIGEST", "IMMEDIATE_ASC"]


@dataclass(frozen=True, slots=True)
class TriageDecision:
    band: TriageBand
    risk_score: int
    should_persist_alert: bool
    requires_human_verdict: bool
    auto_freeze: bool  # Invariant: always False (ASC committee signs every verdict)
    reason: str


def route_triage(
    risk_score: int,
    has_collusion_breach: bool = False,
) -> TriageDecision:
    """Routes Lane B findings into SILENT (<40), DIGEST (40-69), or IMMEDIATE_ASC (>=70 or ring)."""
    clamped = max(0, min(100, int(risk_score)))

    if has_collusion_breach:
        effective_score = max(clamped, 95)
        return TriageDecision(
            band="IMMEDIATE_ASC",
            risk_score=effective_score,
            should_persist_alert=True,
            requires_human_verdict=True,
            auto_freeze=False,
            reason="CRITICAL_COLLUSION_SOL_BREACH detected (>15% primary capital across linked ring).",
        )

    if clamped >= 70:
        return TriageDecision(
            band="IMMEDIATE_ASC",
            risk_score=clamped,
            should_persist_alert=True,
            requires_human_verdict=True,
            auto_freeze=False,
            reason="High-confidence anomaly score (>=70); queued for immediate ASC review.",
        )

    if clamped >= 40:
        return TriageDecision(
            band="DIGEST",
            risk_score=clamped,
            should_persist_alert=True,
            requires_human_verdict=False,
            auto_freeze=False,
            reason="Moderate anomaly score (40-69); batched for weekly ASC digest.",
        )

    return TriageDecision(
        band="SILENT",
        risk_score=clamped,
        should_persist_alert=False,
        requires_human_verdict=False,
        auto_freeze=False,
        reason="Low anomaly score (<40); suppressed to prevent auditor alert fatigue.",
    )
