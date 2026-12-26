"""Central Tier-1 evaluator. Runs every applicable rule and collects all violations."""

import time

from app.policy.rules import (
    cash_aml,
    evergreening,
    insider,
    obligor,
    portfolio,
    unsecured,
)
from app.policy.schemas import (
    BYPASS_ENTRY_TYPES,
    CooperativeState,
    FlaggedField,
    PolicyVerdict,
    Rule,
    TransactionInput,
    Verdict,
)


class PolicyRegistry:
    rules: tuple[Rule, ...] = (
        *cash_aml.RULES,
        *obligor.RULES,
        *unsecured.RULES,
        *insider.RULES,
        *evergreening.RULES,
        *portfolio.RULES,
    )

    @classmethod
    def evaluate(cls, tx: TransactionInput, coop_state: CooperativeState) -> PolicyVerdict:
        started = time.perf_counter_ns()
        flagged: list[FlaggedField] = []
        evaluated: list[str] = []
        skipped: list[str] = []

        if tx.entry_type not in BYPASS_ENTRY_TYPES:
            for rule in cls.rules:
                if rule.applies_to_tenant_type not in ("ALL", coop_state.tenant_type):
                    skipped.append(rule.rule_code)
                    continue
                evaluated.append(rule.rule_code)
                hit = rule.check(tx, coop_state)
                if hit is not None:
                    flagged.append(hit)

        severities = {f.severity for f in flagged}
        verdict: Verdict = "PASS"
        if "HARD_BLOCK" in severities:
            verdict = "HARD_BLOCK"
        elif "SOFT_WARN" in severities:
            verdict = "SOFT_WARN"

        return PolicyVerdict(
            verdict=verdict,
            flagged_fields=flagged,
            evaluated_rules=evaluated,
            skipped_rules=skipped,
            evaluation_us=(time.perf_counter_ns() - started) // 1_000,
        )


def evaluate(tx: TransactionInput, coop_state: CooperativeState) -> PolicyVerdict:
    return PolicyRegistry.evaluate(tx, coop_state)
