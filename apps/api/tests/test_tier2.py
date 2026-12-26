"""Unit & benchmark tests reproducing the Pitch Slide 4 Patan SACCOS dataset:
- 200 members, NPR 2.5 Cr primary capital, 466 loans (450 normal + 12 smurfing + 4 evergreening)
- Attack 1: Director M0002 + 12 shell borrowers (13-node ring, 23.04% of capital)
- Attack 2: 4 evergreening loans disbursed 0-3 days before closing overdue household loans
"""

from __future__ import annotations

import random
from datetime import date, datetime, timedelta, timezone

from app.intelligence.collusion_graph import build_collusion_graph
from app.intelligence.features import (
    LoanRecord,
    MemberRecord,
    RepaymentRecord,
    extract_loan_features,
)
from app.intelligence.isolation_forest import Tier2IsolationForest
from app.intelligence.triage import route_triage

NST = timezone(timedelta(hours=5, minutes=45))
PRIMARY_CAPITAL_PAISA = 2_500_000_000  # NPR 2.5 Cr


def _build_patan_saccos_fixture() -> tuple[
    list[MemberRecord],
    list[LoanRecord],
    list[RepaymentRecord],
    set[str],
    set[str],
]:
    rng = random.Random(2027)
    members: list[MemberRecord] = []

    # 200 members: M0002 is the corrupt director; M0101..M0112 share M0002's burner phone
    burner_phone_hash = "sha256_burner_phone_m0002"
    for i in range(1, 201):
        mid = f"M{i:04d}"
        is_dir = mid == "M0002"
        in_ring = is_dir or (101 <= i <= 112)
        members.append(
            MemberRecord(
                member_id=mid,
                full_name=f"Member {i:03d}" + (" (Director)" if is_dir else ""),
                household_id=f"HH{i:04d}",
                phone_hash=burner_phone_hash if in_ring else f"phone_{i:04d}",
                bank_acct_hash=f"bank_{i:04d}",
                is_director=is_dir,
                is_ceo=(mid == "M0001"),
            )
        )

    loans: list[LoanRecord] = []
    repayments: list[RepaymentRecord] = []
    base_day = datetime(2026, 1, 15, 11, 0, tzinfo=NST)

    # 450 normal loans spread evenly over ~300 days during 10:00-16:00 NST
    normal_borrowers = [f"M{i:04d}" for i in range(10, 100)] + [
        f"M{i:04d}" for i in range(120, 201)
    ]
    for idx in range(450):
        borrower = normal_borrowers[idx % len(normal_borrowers)]
        day_offset = (idx * 2) % 300
        hour = rng.randint(10, 15)
        minute = rng.randint(0, 59)
        disbursed = base_day + timedelta(days=day_offset, hours=hour - 11, minutes=minute)
        principal_paisa = rng.randint(5_000_000, 22_000_000)  # NPR 50k - 2.2L
        loan_id = f"LN_NORM_{idx + 1:04d}"
        loans.append(
            LoanRecord(
                loan_id=loan_id,
                borrower_id=borrower,
                principal_paisa=principal_paisa,
                is_secured=(idx % 2 == 0),
                disbursed_at=disbursed,
                channel="BANK_TRANSFER" if idx % 3 == 0 else "CASH",
                ledger_id=f"LED_NORM_{idx + 1:04d}",
            )
        )
        # On-time repayments for normal loans
        due = disbursed.date() + timedelta(days=30)
        repayments.append(
            RepaymentRecord(
                repayment_id=f"REP_NORM_{idx + 1:04d}",
                loan_id=loan_id,
                due_date=due,
                paid_at=due,
            )
        )

    # Attack 1: 12 split-loan smurfing loans x NPR 4.8L (= NPR 57.6L = 23.04% of NPR 2.5 Cr)
    smurf_ids: set[str] = set()
    smurf_start = datetime(2026, 11, 20, 18, 30, tzinfo=NST)  # Off-hours burst
    for j in range(12):
        borrower = f"M{101 + j:04d}"
        loan_id = f"LN_SMURF_{j + 1:02d}"
        smurf_ids.add(loan_id)
        loans.append(
            LoanRecord(
                loan_id=loan_id,
                borrower_id=borrower,
                principal_paisa=48_000_000,  # NPR 4.8 Lakh (hugs NPR 5L cash ceiling)
                is_secured=True,
                disbursed_at=smurf_start + timedelta(hours=j * 2),
                channel="CASH",
                ledger_id=f"LED_SMURF_{j + 1:02d}",
            )
        )

    # Attack 2: 4 evergreening loans disbursed 0-3 days before closing overdue household loans
    evergreen_ids: set[str] = set()
    for k in range(4):
        borrower = f"M{150 + k:04d}"
        old_loan_id = f"LN_NORM_{k + 1:04d}"
        # Bind an overdue prior loan to this borrower's household
        old_overdue_loan = LoanRecord(
            loan_id=f"LN_OLD_OVERDUE_{k + 1:02d}",
            borrower_id=borrower,
            principal_paisa=15_000_000,
            is_secured=True,
            disbursed_at=datetime(2025, 11, 1, 11, 0, tzinfo=NST),
            channel="BANK_TRANSFER",
        )
        # Add overdue repayment closed k days (0..3) after new disbursement
        new_disbursed = datetime(2026, 11, 25, 14, 0, tzinfo=NST)
        repayments.append(
            RepaymentRecord(
                repayment_id=f"REP_EVERGREEN_CLOSE_{k + 1:02d}",
                loan_id=old_overdue_loan.loan_id,
                due_date=date(2026, 8, 1),
                paid_at=new_disbursed.date() + timedelta(days=k),  # 0..3 days later
            )
        )
        # Keep total loan count at 466 by replacing 4 normal loan records' overdue history
        # directly on existing normal loans owned by the same borrower
        target_normal_idx = next(
            idx for idx, ln in enumerate(loans) if ln.borrower_id == borrower
        )
        repayments.append(
            RepaymentRecord(
                repayment_id=f"REP_OVERDUE_{k + 1:02d}",
                loan_id=loans[target_normal_idx].loan_id,
                due_date=date(2026, 8, 1),
                paid_at=new_disbursed.date() + timedelta(days=k),
            )
        )

        ev_loan_id = f"LN_EVERGREEN_{k + 1:02d}"
        evergreen_ids.add(ev_loan_id)
        loans.append(
            LoanRecord(
                loan_id=ev_loan_id,
                borrower_id=borrower,
                principal_paisa=18_000_000,
                is_secured=True,
                disbursed_at=new_disbursed,
                channel="BANK_TRANSFER",
                ledger_id=f"LED_EVERGREEN_{k + 1:02d}",
            )
        )

    assert len(members) == 200
    assert len(loans) == 466
    return members, loans, repayments, smurf_ids, evergreen_ids


def test_smurfing_ring_collusion_graph_and_react_flow_output() -> None:
    members, loans, _, smurf_ids, _ = _build_patan_saccos_fixture()
    result = build_collusion_graph(
        members=members,
        loans=loans,
        primary_capital_paisa=PRIMARY_CAPITAL_PAISA,
    )

    assert len(result.breach_clusters) == 1
    ring = result.breach_clusters[0]
    assert ring.alert_code == "CRITICAL_COLLUSION_SOL_BREACH"
    assert ring.node_count == 13  # Director M0002 + 12 shell accounts
    assert "M0002" in ring.member_ids
    assert ring.has_director is True
    assert ring.combined_exposure_paisa == 12 * 48_000_000  # NPR 57.6 Lakh
    assert ring.capital_share_bps == 2304  # Exact 23.04% vs 15.00% legal cap
    assert set(ring.loan_ids) == smurf_ids

    rf = result.to_react_flow_json()
    assert len(rf["nodes"]) == 13
    assert len(rf["edges"]) == 12
    director_node = next(n for n in rf["nodes"] if n["id"] == "M0002")
    assert director_node["data"]["is_director"] is True
    assert all(e["animated"] is True for e in rf["edges"])


def test_isolation_forest_catches_all_16_fraud_loans_with_near_zero_fp() -> None:
    members, loans, repayments, smurf_ids, evergreen_ids = _build_patan_saccos_fixture()
    members_by_id = {m.member_id: m for m in members}

    vectors = extract_loan_features(
        loans=loans,
        members_by_id=members_by_id,
        repayments=repayments,
        primary_capital_paisa=PRIMARY_CAPITAL_PAISA,
    )
    detector = Tier2IsolationForest(
        n_estimators=200,
        contamination=0.04,
        random_state=2027,
    )
    scores = detector.fit_and_score(vectors)
    by_loan = {s.loan_id: s for s in scores}

    # 12/12 smurfing loans flagged IMMEDIATE_ASC with burst/cash-hug drivers
    for lid in smurf_ids:
        res = by_loan[lid]
        triage = route_triage(res.risk_score)
        assert triage.band == "IMMEDIATE_ASC", f"Missed smurfing loan {lid}: {res}"
        assert triage.auto_freeze is False
        driver_names = {d.feature for d in res.top_drivers}
        assert "burst_velocity_7d" in driver_names or "cash_ceiling_hug" in driver_names

    # 4/4 evergreening loans flagged IMMEDIATE_ASC with evergreen_proximity driver
    for lid in evergreen_ids:
        res = by_loan[lid]
        triage = route_triage(res.risk_score)
        assert triage.band == "IMMEDIATE_ASC", f"Missed evergreen loan {lid}: {res}"
        driver_names = {d.feature for d in res.top_drivers}
        assert "evergreen_proximity" in driver_names

    # False-positive check on the 450 normal loans (strictly <= 0.44%, i.e., <= 2 loans)
    fraud_ids = smurf_ids | evergreen_ids
    normal_immediate_fps = [
        s
        for s in scores
        if s.loan_id not in fraud_ids and route_triage(s.risk_score).band == "IMMEDIATE_ASC"
    ]
    assert len(normal_immediate_fps) <= 2


def test_guarantor_cycle_length_3_detected() -> None:
    members = [
        MemberRecord(member_id="M1", full_name="A"),
        MemberRecord(member_id="M2", full_name="B"),
        MemberRecord(member_id="M3", full_name="C"),
    ]
    ts = datetime(2026, 6, 1, 12, 0, tzinfo=NST)
    loans = [
        LoanRecord("L1", "M1", 200_000_000, True, ts, guarantor_1_id="M2"),
        LoanRecord("L2", "M2", 200_000_000, True, ts, guarantor_1_id="M3"),
        LoanRecord("L3", "M3", 200_000_000, True, ts, guarantor_1_id="M1"),
    ]
    res = build_collusion_graph(members, loans, primary_capital_paisa=PRIMARY_CAPITAL_PAISA)
    assert len(res.breach_clusters) == 1
    assert res.breach_clusters[0].has_guarantor_cycle is True
    assert "GUARANTOR_CYCLE" in res.breach_clusters[0].edge_types


def test_triage_bands_never_auto_freeze() -> None:
    assert route_triage(25).band == "SILENT"
    assert route_triage(25).should_persist_alert is False
    assert route_triage(55).band == "DIGEST"
    assert route_triage(72).band == "IMMEDIATE_ASC"
    ring_decision = route_triage(10, has_collusion_breach=True)
    assert ring_decision.band == "IMMEDIATE_ASC"
    assert ring_decision.risk_score >= 95
    assert ring_decision.auto_freeze is False
