"""SQLAlchemy 2.0 ORM models for the ten SahakariShield schema tables."""
import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Cooperative(Base):
    __tablename__ = "cooperatives"

    coop_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    tenant_type: Mapped[str] = mapped_column(String(20), nullable=False)
    slug: Mapped[str] = mapped_column(String(64), nullable=False)
    name_en: Mapped[str] = mapped_column(String(255), nullable=False)
    name_ne: Mapped[str] = mapped_column(String(255), nullable=False)
    reg_no: Mapped[str] = mapped_column(String(100), nullable=False)
    primary_capital_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    total_deposits_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    liquid_reserve_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    npl_pct: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False, server_default=text("0.00"))
    day_end_closed_date: Mapped[date | None] = mapped_column(Date)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        UniqueConstraint("coop_id", "email", name="uq_users_coop_email"),
        UniqueConstraint("user_id", "coop_id", name="uq_users_user_coop"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    coop_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("cooperatives.coop_id"), nullable=False)
    member_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    role: Mapped[str] = mapped_column(String(30), nullable=False)
    email: Mapped[str | None] = mapped_column(String(320))
    phone: Mapped[str | None] = mapped_column(String(15))
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Member(Base):
    __tablename__ = "members"
    __table_args__ = (UniqueConstraint("member_id", "coop_id", name="uq_members_member_coop"),)

    member_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    coop_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("cooperatives.coop_id"), nullable=False)
    full_name: Mapped[str] = mapped_column(String(200), nullable=False)
    full_name_en: Mapped[str] = mapped_column(String(255), nullable=False)
    full_name_ne: Mapped[str | None] = mapped_column(String(255))
    phone: Mapped[str | None] = mapped_column(String(15))
    email: Mapped[str | None] = mapped_column(String(255))
    active_debt_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    share_capital_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    credit_score: Mapped[int] = mapped_column(Integer, nullable=False, server_default=text("700"))
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    household_id: Mapped[str | None] = mapped_column(String(100))
    phone_hash: Mapped[str | None] = mapped_column(String(128))
    bank_acct_hash: Mapped[str | None] = mapped_column(String(128))
    is_director: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    is_ceo: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    regular_savings_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class LedgerEntry(Base):
    __tablename__ = "ledger_entries"
    __table_args__ = (
        UniqueConstraint("coop_id", "seq_no", name="uq_ledger_coop_seq"),
        UniqueConstraint("coop_id", "prev_hash", name="uq_ledger_coop_prev_hash"),
        ForeignKeyConstraint(["member_id", "coop_id"], ["members.member_id", "members.coop_id"]),
        ForeignKeyConstraint(["maker_user_id", "coop_id"], ["users.user_id", "users.coop_id"]),
        ForeignKeyConstraint(["checker_user_id", "coop_id"], ["users.user_id", "users.coop_id"]),
    )

    ledger_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    coop_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("cooperatives.coop_id"), nullable=False)
    seq_no: Mapped[int] = mapped_column(BigInteger, nullable=False)
    business_date: Mapped[date] = mapped_column(Date, nullable=False)
    entry_type: Mapped[str] = mapped_column(String(40), nullable=False)
    channel: Mapped[str] = mapped_column(String(40), nullable=False)
    member_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    amount_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False)
    reverses_entry_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("ledger_entries.ledger_id"))
    maker_user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    checker_user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    payload_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, server_default=text("'{}'::jsonb"))
    prev_hash: Mapped[str | None] = mapped_column(String(64))
    entry_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    hash_version: Mapped[str] = mapped_column(String(32), nullable=False, server_default=text("'legacy-v1'"))
    transaction_id: Mapped[str] = mapped_column(String(40), nullable=False)
    reference_no: Mapped[str] = mapped_column(String(64), nullable=False)
    purpose: Mapped[str] = mapped_column(Text, nullable=False)
    guarantor_role: Mapped[str] = mapped_column(String(32), nullable=False, server_default=text("'NONE'"))
    guarantor_member_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    interest_spread_pct: Mapped[Decimal | None] = mapped_column(Numeric(4, 2))
    tenure_months: Mapped[int | None] = mapped_column(Integer)
    collateral_type: Mapped[str] = mapped_column(String(32), nullable=False, server_default=text("'NONE'"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TransactionDraft(Base):
    __tablename__ = "transaction_drafts"
    __table_args__ = (
        ForeignKeyConstraint(["maker_user_id", "coop_id"], ["users.user_id", "users.coop_id"]),
        ForeignKeyConstraint(["checker_user_id", "coop_id"], ["users.user_id", "users.coop_id"]),
        Index("uq_transaction_draft_pending_reference", "coop_id", "reference_no", unique=True,
              postgresql_where=text("status = 'PENDING'")),
    )

    draft_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    coop_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("cooperatives.coop_id"), nullable=False)
    maker_user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    checker_user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    reference_no: Mapped[str] = mapped_column(String(64), nullable=False)
    transaction_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, server_default=text("'PENDING'"))
    ledger_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("ledger_entries.ledger_id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class MerkleAnchor(Base):
    __tablename__ = "merkle_anchors"
    __table_args__ = (UniqueConstraint("coop_id", "batch_date", name="uq_anchor_coop_date"),)

    anchor_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    coop_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("cooperatives.coop_id"), nullable=False)
    batch_date: Mapped[date] = mapped_column(Date, nullable=False)
    seq_from: Mapped[int] = mapped_column(BigInteger, nullable=False)
    seq_to: Mapped[int] = mapped_column(BigInteger, nullable=False)
    leaf_count: Mapped[int] = mapped_column(BigInteger, nullable=False)
    merkle_root_hex: Mapped[str] = mapped_column(String(128), nullable=False)
    ed25519_sig_hex: Mapped[str] = mapped_column(String(256), nullable=False)
    witness_type: Mapped[str] = mapped_column(String(40), nullable=False)
    witness_token_b64: Mapped[str | None] = mapped_column(Text)
    anchored_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Loan(Base):
    __tablename__ = "loans"
    __table_args__ = (
        ForeignKeyConstraint(["borrower_id", "coop_id"], ["members.member_id", "members.coop_id"]),
        ForeignKeyConstraint(["guarantor_1_id", "coop_id"], ["members.member_id", "members.coop_id"]),
        ForeignKeyConstraint(["guarantor_2_id", "coop_id"], ["members.member_id", "members.coop_id"]),
    )

    loan_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    coop_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("cooperatives.coop_id"), nullable=False)
    borrower_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    principal_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False)
    interest_rate_bps: Mapped[int] = mapped_column(Integer, nullable=False)
    tenure_months: Mapped[int | None] = mapped_column(Integer)
    sector: Mapped[str] = mapped_column(String(100), nullable=False)
    is_secured: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    collateral_parcel_id: Mapped[str | None] = mapped_column(String(100))
    ltv_bps: Mapped[int | None] = mapped_column(Integer)
    guarantor_1_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    guarantor_2_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    disbursed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class LoanRepayment(Base):
    __tablename__ = "loan_repayments"

    repayment_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    coop_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("cooperatives.coop_id"), nullable=False)
    loan_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("loans.loan_id"), nullable=False)
    due_date: Mapped[date] = mapped_column(Date, nullable=False)
    due_principal_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    due_interest_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default=text("0"))
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    paid_ledger_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("ledger_entries.ledger_id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PolicyRule(Base):
    __tablename__ = "policy_rules"

    rule_code: Mapped[str] = mapped_column(String(80), primary_key=True)
    version_tag: Mapped[str] = mapped_column(String(40), primary_key=True)
    coop_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("cooperatives.coop_id"))
    applies_to_tenant_type: Mapped[str | None] = mapped_column(String(20))
    severity: Mapped[str] = mapped_column(String(20), nullable=False)
    params_jsonb: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, server_default=text("'{}'::jsonb"))
    legal_citation: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class BankStatementRow(Base):
    __tablename__ = "bank_statement_rows"
    __table_args__ = (UniqueConstraint("coop_id", "bank_ref", name="uq_bank_row_coop_ref"),)

    row_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    coop_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("cooperatives.coop_id"), nullable=False)
    txn_date: Mapped[date] = mapped_column(Date, nullable=False)
    bank_ref: Mapped[str] = mapped_column(String(160), nullable=False)
    direction: Mapped[str] = mapped_column(String(10), nullable=False)
    amount_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False)
    matched_ledger_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("ledger_entries.ledger_id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ComplianceAlert(Base):
    __tablename__ = "compliance_alerts"

    alert_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    coop_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("cooperatives.coop_id"), nullable=False)
    source_tier: Mapped[str] = mapped_column(String(40), nullable=False)
    risk_score: Mapped[Decimal] = mapped_column(Numeric(6, 5), nullable=False, server_default=text("0"))
    triage_band: Mapped[str] = mapped_column(String(20), nullable=False)
    linked_ledger_ids: Mapped[list[uuid.UUID]] = mapped_column(ARRAY(UUID(as_uuid=True)), nullable=False, server_default=text("ARRAY[]::uuid[]"))
    explanation_jsonb: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, server_default=text("'{}'::jsonb"))
    status: Mapped[str] = mapped_column(String(40), nullable=False, server_default=text("'OPEN'"))
    verdict_ledger_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("ledger_entries.ledger_id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PayrollVerification(Base):
    __tablename__ = "payroll_verifications"
    __table_args__ = (
        UniqueConstraint("coop_id", "niural_proof_id", name="uq_payroll_coop_proof"),
        ForeignKeyConstraint(["member_id", "coop_id"], ["members.member_id", "members.coop_id"]),
    )

    verification_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    coop_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("cooperatives.coop_id"), nullable=False)
    member_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    niural_proof_id: Mapped[str] = mapped_column(String(160), nullable=False)
    employer_name: Mapped[str] = mapped_column(String(255), nullable=False, server_default=text("''"))
    proof_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    period_start: Mapped[date] = mapped_column(Date, nullable=False)
    period_end: Mapped[date] = mapped_column(Date, nullable=False)
    gross_income_paisa: Mapped[int] = mapped_column(BigInteger, nullable=False)
    verified_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


__all__ = [
    "BankStatementRow",
    "Base",
    "ComplianceAlert",
    "Cooperative",
    "LedgerEntry",
    "Loan",
    "LoanRepayment",
    "Member",
    "MerkleAnchor",
    "PayrollVerification",
    "PolicyRule",
    "TransactionDraft",
    "User",
]
