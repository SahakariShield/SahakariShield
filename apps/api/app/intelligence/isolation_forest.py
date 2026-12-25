"""IsolationForest anomaly detector with 0-100 risk scaling and Z-score drivers."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from sklearn.ensemble import IsolationForest

from app.intelligence.features import FEATURE_NAMES, FeatureVector

# Minimum baseline std per feature to prevent divide-by-zero on sparse binary/low-variance columns
_MIN_BASELINE_STD = np.array([0.005, 0.08, 0.08, 0.25, 0.40, 0.03], dtype=np.float64)


@dataclass(frozen=True, slots=True)
class AnomalyDriver:
    feature: str
    value: float
    z_score: float
    summary: str

    def to_dict(self) -> dict[str, object]:
        return {
            "feature": self.feature,
            "value": round(self.value, 4),
            "z_score": round(self.z_score, 2),
            "summary": self.summary,
        }


@dataclass(frozen=True, slots=True)
class AnomalyScoreResult:
    loan_id: str
    borrower_id: str
    ledger_id: str | None
    risk_score: int
    raw_decision: float
    anomaly_depth_score: float
    top_drivers: list[AnomalyDriver]
    features: dict[str, float]

    def to_explanation_json(self) -> dict[str, object]:
        return {
            "loan_id": self.loan_id,
            "borrower_id": self.borrower_id,
            "risk_score": self.risk_score,
            "raw_decision": round(self.raw_decision, 6),
            "anomaly_depth_score": round(self.anomaly_depth_score, 6),
            "drivers": [d.to_dict() for d in self.top_drivers],
            "features": self.features,
        }


class Tier2IsolationForest:
    """Unsupervised Lane B detector using IsolationForest + robust Z-score explanations."""

    def __init__(
        self,
        n_estimators: int = 200,
        contamination: float = 0.04,
        random_state: int = 2027,
    ) -> None:
        self.n_estimators = n_estimators
        self.contamination = contamination
        self.random_state = random_state
        self._model = IsolationForest(
            n_estimators=n_estimators,
            contamination=contamination,
            random_state=random_state,
        )
        self._baseline_mean: np.ndarray | None = None
        self._baseline_std: np.ndarray | None = None

    def fit_and_score(self, vectors: list[FeatureVector]) -> list[AnomalyScoreResult]:
        """Fits on the cooperative's loan matrix and returns 0-100 risk scores + Z-score drivers."""
        if not vectors:
            return []

        x = np.array([v.to_list() for v in vectors], dtype=np.float64)

        if len(vectors) < 10:
            # Too few loans for a meaningful forest; score conservatively via Z-scores only
            self._baseline_mean = np.mean(x, axis=0)
            self._baseline_std = np.maximum(np.std(x, axis=0), _MIN_BASELINE_STD)
            return [
                self._build_result(v, row, decision=0.1, depth=0.4, neg_span=0.1, pos_cutoff=0.05, d_max=0.2)
                for v, row in zip(vectors, x)
            ]

        self._model.fit(x)
        decisions = self._model.decision_function(x)      # < 0 => predicted anomaly
        depth_scores = -self._model.score_samples(x)        # higher => shorter isolation path (0..1)

        # Estimate clean-population mean/std from inliers so organized fraud clusters
        # do not inflate the baseline and mask their own Z-scores.
        inlier_mask = decisions >= 0.0
        baseline_x = x[inlier_mask] if np.sum(inlier_mask) >= 5 else x
        self._baseline_mean = np.mean(baseline_x, axis=0)
        self._baseline_std = np.maximum(np.std(baseline_x, axis=0), _MIN_BASELINE_STD)

        neg_values = decisions[decisions < 0.0]
        pos_values = decisions[decisions >= 0.0]
        neg_span = float(max(np.max(np.abs(neg_values)), 0.05)) if len(neg_values) > 0 else 0.05
        pos_cutoff = (
            float(max(np.percentile(pos_values, 5), 1e-4))
            if len(pos_values) > 0
            else 0.05
        )
        d_max = float(max(np.max(decisions), pos_cutoff + 1e-4))

        results: list[AnomalyScoreResult] = []
        for vec, row, dec, depth in zip(vectors, x, decisions, depth_scores):
            results.append(
                self._build_result(
                    vec=vec,
                    row=row,
                    decision=float(dec),
                    depth=float(depth),
                    neg_span=neg_span,
                    pos_cutoff=pos_cutoff,
                    d_max=d_max,
                )
            )
        return results

    def _build_result(
        self,
        vec: FeatureVector,
        row: np.ndarray,
        decision: float,
        depth: float,
        neg_span: float,
        pos_cutoff: float,
        d_max: float,
    ) -> AnomalyScoreResult:
        assert self._baseline_mean is not None and self._baseline_std is not None
        z_scores = (row - self._baseline_mean) / self._baseline_std
        max_pos_z = float(np.max(z_scores))

        # Calibrate 0-100 risk score:
        # - True anomalies (decision < 0 AND real structural deviation) -> 70..100 (IMMEDIATE_ASC)
        # - Borderline / forced-contamination normal tails -> 40..69 (DIGEST)
        # - Normal loans -> 0..39 (SILENT)
        if decision < 0.0 and (depth >= 0.56 or max_pos_z >= 3.0):
            ratio = min(1.0, abs(decision) / neg_span)
            risk_score = min(100, 70 + int(round(ratio * 30)))
        elif decision < 0.0:
            # Guard against forced contamination false positives on clean portfolios
            risk_score = 55
        elif decision < pos_cutoff:
            frac = decision / pos_cutoff
            risk_score = 40 + int(round((1.0 - frac) * 29))
        else:
            span = max(d_max - pos_cutoff, 1e-6)
            frac = min(1.0, (decision - pos_cutoff) / span)
            risk_score = max(0, int(round((1.0 - frac) * 39)))

        # Rank top positive/magnitude drivers for human ASC explanation bars
        ranked_indices = np.argsort(-np.abs(z_scores))
        drivers: list[AnomalyDriver] = []
        for idx in ranked_indices[:3]:
            z_val = float(z_scores[idx])
            if abs(z_val) < 0.5 and len(drivers) > 0:
                continue
            fname = FEATURE_NAMES[int(idx)]
            sign = "+" if z_val >= 0 else ""
            drivers.append(
                AnomalyDriver(
                    feature=fname,
                    value=float(row[idx]),
                    z_score=z_val,
                    summary=f"{fname}: {sign}{z_val:.1f} sigma",
                )
            )

        return AnomalyScoreResult(
            loan_id=vec.loan_id,
            borrower_id=vec.borrower_id,
            ledger_id=vec.ledger_id,
            risk_score=risk_score,
            raw_decision=decision,
            anomaly_depth_score=depth,
            top_drivers=drivers,
            features=vec.to_dict(),
        )
