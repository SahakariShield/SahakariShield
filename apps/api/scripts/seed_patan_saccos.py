"""Idempotent deterministic demo seed; run after Alembic migrations.

The seed utility deliberately uses the PostgreSQL admin connection because
tenant tables enforce RLS and the fixture creates multiple tenants in one run.
Never expose the admin connection string outside local development.
"""
import asyncio
import hashlib
import os
import random
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID, uuid4

import rfc8785
from sqlalchemy import func, select
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.auth import hash_password
from app.models import (
    BankStatementRow,
    ComplianceAlert,
    Cooperative,
    LedgerEntry,
    Loan,
    Member,
    User,
)

random.seed(42)
PATAN_COOP_ID = UUID("11111111-1111-4111-8111-111111111111")
AAMA_COOP_ID = UUID("22222222-2222-4222-8222-222222222222")
MANAGER_USER_ID = UUID("aaaa0001-0000-4000-8000-000000000001")
TELLER_USER_ID = UUID("aaaa0002-0000-4000-8000-000000000002")
AUDITOR_USER_ID = UUID("aaaa0003-0000-4000-8000-000000000003")
SITA_USER_ID = UUID("aaaa0004-0000-4000-8000-000000000004")
AAMA_USER_ID = UUID("aaaa0005-0000-4000-8000-000000000005")
FEATURED_MEMBERS = {
    2: ("Narayan Shrestha", "9851001122", 50_000_000, True),
    14: ("Sita Tamang", "9841203040", 10_000_000, False),
    21: ("Kamala Rai", "9841334455", 18_000_000, False),
    31: ("Dipak Maharjan", "9841667788", 8_500_000, False),
    37: ("Ram Bahadur Gurung", "9851223344", 24_000_000, False),
    42: ("Hari Bahadur Thapa", "9841990011", 62_000_000, False),
    88: ("Prakash Karki", "9851778899", 4_500_000, False),
}
DEMO_PASSWORD = os.getenv("DEMO_PASSWORD", "123456")
ADMIN_DATABASE_URL = os.getenv("SEED_DATABASE_URL") or os.getenv("POSTGRES_ADMIN_URL")
if not ADMIN_DATABASE_URL:
    raise RuntimeError("Set SEED_DATABASE_URL or POSTGRES_ADMIN_URL for the demo seed.")
SEED_DATABASE_URL = make_url(ADMIN_DATABASE_URL).set(
    database=os.getenv("SEED_DATABASE_NAME", "sahakarishield")
).render_as_string(hide_password=False)

SEED_ENGINE = create_async_engine(SEED_DATABASE_URL, pool_pre_ping=True)
SeedSessionLocal = async_sessionmaker(
    bind=SEED_ENGINE,
    expire_on_commit=False,
    autoflush=False,
)


async def seed() -> None:
    async with SeedSessionLocal() as db:
        async with db.begin():
            patan = (
                await db.execute(
                    select(Cooperative).where(
                        Cooperative.name == "Patan Samudayik SACCOS"
                    )
                )
            ).scalar_one_or_none()
            if not patan:
                patan = Cooperative(
                    coop_id=PATAN_COOP_ID,
                    name="Patan Samudayik SACCOS",
                    tenant_type="SACCOS",
                    slug="patan-saccos",
                    name_en="Patan Samudayik SACCOS",
                    name_ne="पाटन सामुदायिक बचत तथा ऋण सहकारी",
                    reg_no="DEMO-PATAN-001",
                    primary_capital_paisa=2_500_000_000,
                )
                db.add(patan)
                await db.flush()

            aama = (
                await db.execute(
                    select(Cooperative).where(
                        Cooperative.name == "Patan Ward-12 Aama Samuha"
                    )
                )
            ).scalar_one_or_none()
            if not aama:
                aama = Cooperative(
                    coop_id=AAMA_COOP_ID,
                    name="Patan Ward-12 Aama Samuha",
                    tenant_type="AAMA_SAMUHA",
                    slug="patan-aama-12",
                    name_en="Patan Ward-12 Aama Samuha",
                    name_ne="पाटन वडा-१२ आमा समूह",
                    reg_no="DEMO-AAMA-012",
                    primary_capital_paisa=0,
                )
                db.add(aama)
                await db.flush()

            accounts = [
                (MANAGER_USER_ID, "manager@patansaccos.org.np", "MANAGER", patan.coop_id, "9851098765"),
                (TELLER_USER_ID, "teller@patansaccos.org.np", "TELLER", patan.coop_id, "9841556677"),
                (AUDITOR_USER_ID, "auditor@patansaccos.org.np", "ASC_AUDITOR", patan.coop_id, "9851122334"),
                (SITA_USER_ID, "sita.tamang@example.com.np", "DEPOSITOR", patan.coop_id, "9841203040"),
                (AAMA_USER_ID, "admin@patanaama12.org.np", "AAMA_ADMIN", aama.coop_id, "9841889900"),
            ]
            for user_id, email, role, coop_id, phone in accounts:
                existing = (
                    await db.execute(
                        select(User).where(
                            User.coop_id == coop_id,
                            User.email == email,
                        )
                    )
                ).scalar_one_or_none()
                if existing is None:
                    db.add(
                        User(
                            user_id=user_id,
                            coop_id=coop_id,
                            role=role,
                            email=email,
                            phone=phone,
                            password_hash=hash_password(DEMO_PASSWORD),
                        )
                    )
                else:
                    existing.phone = phone
            await db.flush()

            members = (
                await db.execute(
                    select(Member).where(Member.coop_id == patan.coop_id)
                )
            ).scalars().all()
            if not members:
                now = datetime.now(timezone.utc)
                members = [
                    Member(
                        member_id=UUID(f"bbbb{index:04d}-0000-4000-8000-00000000{index:04d}"),
                        coop_id=patan.coop_id,
                        full_name=FEATURED_MEMBERS[index][0] if index in FEATURED_MEMBERS else f"Demo Member {index:04d}",
                        full_name_en=FEATURED_MEMBERS[index][0] if index in FEATURED_MEMBERS else f"Demo Member {index:04d}",
                        phone=FEATURED_MEMBERS[index][1] if index in FEATURED_MEMBERS else f"980000{index:04d}",
                        joined_at=now - timedelta(
                            days=540 if index == 14 else random.randint(200, 1800)
                        ),
                        household_id=f"HH-{index:04d}",
                        phone_hash=f"phone-{index:04d}",
                        bank_acct_hash=f"bank-{index:04d}",
                        is_director=FEATURED_MEMBERS[index][3] if index in FEATURED_MEMBERS else False,
                        regular_savings_paisa=(
                            FEATURED_MEMBERS[index][2]
                            if index in FEATURED_MEMBERS
                            else random.randint(50_000_000, 100_000_000)
                        ),
                    )
                    for index in range(1, 201)
                ]
                db.add_all(members)
                await db.flush()

            for index, member in enumerate(members, start=1):
                if not member.phone:
                    member.phone = f"980000{index:04d}"
                if not member.full_name_en:
                    member.full_name_en = member.full_name

            sita = next(
                (member for member in members if member.full_name == "Sita Tamang"),
                None,
            )
            if sita:
                sita.regular_savings_paisa = 10_000_000
                sita.joined_at = datetime.now(timezone.utc) - timedelta(days=540)
                depositor = (
                    await db.execute(
                        select(User).where(
                            User.coop_id == patan.coop_id,
                            User.email == "sita.tamang@example.com.np",
                        )
                    )
                ).scalar_one_or_none()
                if depositor:
                    depositor.member_id = sita.member_id
                    depositor.phone = sita.phone or "9841203040"

            patan.total_deposits_paisa = sum(
                int(member.regular_savings_paisa) for member in members
            )
            # Seeded demo reserves are fully liquid, so the statutory 15% floor
            # is met without creating a misleading liquidity breach at startup.
            patan.liquid_reserve_paisa = patan.total_deposits_paisa

            has_loan = (
                await db.execute(
                    select(Loan.loan_id)
                    .where(Loan.coop_id == patan.coop_id)
                    .limit(1)
                )
            ).first()
            if not has_loan:
                now = datetime.now(timezone.utc)
                for index in range(450):
                    member = members[index % len(members)]
                    db.add(
                        Loan(
                            coop_id=patan.coop_id,
                            borrower_id=member.member_id,
                            principal_paisa=random.randint(100_000, 2_000_000) * 100,
                            interest_rate_bps=1200,
                            sector=["AGRICULTURE", "TRADE", "EDUCATION"][index % 3],
                            is_secured=index % 3 == 0,
                            ltv_bps=5000 if index % 3 == 0 else None,
                            disbursed_at=now - timedelta(days=random.randint(30, 700)),
                        )
                    )

                director = members[1]
                director.phone_hash = "burner-ring-shared"
                for index in range(12):
                    member = members[100 + index]
                    member.phone_hash = "burner-ring-shared"
                    db.add(
                        Loan(
                            coop_id=patan.coop_id,
                            borrower_id=member.member_id,
                            principal_paisa=48_000_000,
                            interest_rate_bps=1800,
                            sector="TRADE",
                            is_secured=False,
                            disbursed_at=now - timedelta(days=20 + index),
                            guarantor_1_id=director.member_id,
                        )
                    )
                for index in range(4):
                    member = members[80 + index]
                    db.add(
                        Loan(
                            coop_id=patan.coop_id,
                            borrower_id=member.member_id,
                            principal_paisa=35_000_000,
                            interest_rate_bps=1600,
                            sector="TRADE",
                            is_secured=False,
                            disbursed_at=now - timedelta(days=index),
                            guarantor_1_id=director.member_id,
                        )
                    )

            loan_totals = (
                await db.execute(
                    select(Loan.borrower_id, func.coalesce(func.sum(Loan.principal_paisa), 0))
                    .where(Loan.coop_id == patan.coop_id)
                    .group_by(Loan.borrower_id)
                )
            ).all()
            debt_by_member = {borrower_id: int(total) for borrower_id, total in loan_totals}
            for member in members:
                member.active_debt_paisa = debt_by_member.get(member.member_id, 0)

            ledger_exists = (
                await db.execute(
                    select(LedgerEntry.ledger_id)
                    .where(LedgerEntry.coop_id == patan.coop_id)
                    .limit(1)
                )
            ).first()
            if not ledger_exists:
                maker = (
                    await db.execute(
                        select(User).where(
                            User.coop_id == patan.coop_id,
                            User.role == "TELLER",
                        )
                    )
                ).scalar_one()
                checker = (
                    await db.execute(
                        select(User).where(
                            User.coop_id == patan.coop_id,
                            User.role == "MANAGER",
                        )
                    )
                ).scalar_one()
                last_hash = None
                for index in range(50):
                    business_date = date(2026, 12, 1) + timedelta(days=index % 24)
                    amount = (1250 + index * 125) * 100
                    members[index].regular_savings_paisa += amount
                    patan.total_deposits_paisa += amount
                    patan.liquid_reserve_paisa += amount
                    ledger_id = uuid4()
                    transaction_id = f"TX-DEMO-{index + 1:04d}"
                    reference_no = f"DEMO-BANK-{index + 1:04d}"
                    purpose = "Synthetic demo bank deposit"
                    payload_json = {
                        "demo_bank_ref": f"BNK_DEMO_{index + 1:03d}",
                        "demo_only": True,
                    }
                    material = {
                        "ledger_id": str(ledger_id),
                        "coop_id": str(patan.coop_id),
                        "seq_no": index + 1,
                        "business_date": business_date.isoformat(),
                        "entry_type": "DEPOSIT",
                        "channel": "BANK_TRANSFER",
                        "member_id": str(members[index].member_id),
                        "amount_paisa": amount,
                        "transaction_id": transaction_id,
                        "reference_no": reference_no,
                        "purpose": purpose,
                        "guarantor_role": "NONE",
                        "guarantor_member_id": None,
                        "interest_spread_pct": None,
                        "tenure_months": None,
                        "collateral_type": "NONE",
                        "maker_user_id": str(maker.user_id),
                        "checker_user_id": str(checker.user_id),
                        "payload_json": payload_json,
                        "prev_hash": last_hash,
                    }
                    last_hash = hashlib.sha256(rfc8785.dumps(material)).hexdigest()
                    db.add(
                        LedgerEntry(
                            ledger_id=ledger_id,
                            coop_id=patan.coop_id,
                            seq_no=index + 1,
                            business_date=business_date,
                            entry_type="DEPOSIT",
                            channel="BANK_TRANSFER",
                            member_id=members[index].member_id,
                            amount_paisa=amount,
                            maker_user_id=maker.user_id,
                            checker_user_id=checker.user_id,
                            payload_json=payload_json,
                            prev_hash=material["prev_hash"],
                            entry_hash=last_hash,
                            transaction_id=transaction_id,
                            reference_no=reference_no,
                            purpose=purpose,
                            guarantor_role="NONE",
                            guarantor_member_id=None,
                            interest_spread_pct=None,
                            tenure_months=None,
                            collateral_type="NONE",
                        )
                    )

            # Mirror the 50 synthetic ledger deposits as already-matched bank
            # statement rows, plus one planted unmatched debit for the ASC queue.
            await db.flush()
            demo_entries = (
                await db.execute(
                    select(LedgerEntry).where(
                        LedgerEntry.coop_id == patan.coop_id,
                        LedgerEntry.entry_type == "DEPOSIT",
                        LedgerEntry.channel == "BANK_TRANSFER",
                    )
                )
            ).scalars().all()
            existing_bank_refs = set(
                (
                    await db.execute(
                        select(BankStatementRow.bank_ref).where(
                            BankStatementRow.coop_id == patan.coop_id
                        )
                    )
                ).scalars().all()
            )
            for entry in demo_entries:
                bank_ref = entry.payload_json.get("demo_bank_ref")
                if bank_ref and bank_ref not in existing_bank_refs:
                    db.add(
                        BankStatementRow(
                            coop_id=patan.coop_id,
                            txn_date=entry.business_date,
                            bank_ref=bank_ref,
                            direction="CREDIT",
                            amount_paisa=entry.amount_paisa,
                            matched_ledger_id=entry.ledger_id,
                        )
                    )
                    existing_bank_refs.add(bank_ref)

            unmatched_ref = "BNK_DEMO_UNMATCHED_DEBIT"
            if unmatched_ref not in existing_bank_refs:
                db.add(
                    BankStatementRow(
                        coop_id=patan.coop_id,
                        txn_date=date(2026, 12, 25),
                        bank_ref=unmatched_ref,
                        direction="DEBIT",
                        amount_paisa=185_000_000,
                    )
                )
            existing_alerts = (
                await db.execute(
                    select(ComplianceAlert).where(
                        ComplianceAlert.coop_id == patan.coop_id,
                        ComplianceAlert.source_tier == "BANK_RECON",
                    )
                )
            ).scalars().all()
            if not any(
                alert.explanation_jsonb.get("bank_ref") == unmatched_ref
                for alert in existing_alerts
            ):
                db.add(
                    ComplianceAlert(
                        coop_id=patan.coop_id,
                        source_tier="BANK_RECON",
                        risk_score=Decimal("1.00000"),
                        triage_band="CRITICAL",
                        explanation_jsonb={
                            "alert_code": "CRITICAL_OFF_LEDGER_CASH_LEAK",
                            "bank_ref": unmatched_ref,
                            "amount_paisa": 185_000_000,
                            "txn_date": "2026-12-25",
                            "demo_only": True,
                        },
                    )
                )

            aama_members = (
                await db.execute(
                    select(Member).where(Member.coop_id == aama.coop_id)
                )
            ).scalars().all()
            if not aama_members:
                db.add_all(
                    [
                        Member(
                            coop_id=aama.coop_id,
                            full_name=f"Aama Samuha Member {index:02d}",
                            full_name_en=f"Aama Samuha Member {index:02d}",
                            phone=f"970000{index:04d}",
                            joined_at=datetime.now(timezone.utc)
                            - timedelta(days=365 - index),
                            household_id=f"AAMA-HH-{index:02d}",
                            regular_savings_paisa=0,
                        )
                        for index in range(1, 26)
                    ]
                )
            else:
                for index, member in enumerate(aama_members, start=1):
                    if not member.phone:
                        member.phone = f"970000{index:04d}"
                    if not member.full_name_en:
                        member.full_name_en = member.full_name

            print(
                "Seeded Patan SACCOS: 200 members, 450 normal + 16 attack loans."
            )
            print(
                "Seeded Aama Samuha: 25 members; 50 demo bank transfers "
                "have hash-chained ledger rows."
            )
            print(
                f"Demo login password: {DEMO_PASSWORD} "
                "(local demo only; override DEMO_PASSWORD before sharing)."
            )
            print(
                "No signed external RFC 3161 timestamp is fabricated; "
                "daily anchoring remains a separate integration."
            )


async def main() -> None:
    try:
        await seed()
    finally:
        await SEED_ENGINE.dispose()


if __name__ == "__main__":
    asyncio.run(main())
