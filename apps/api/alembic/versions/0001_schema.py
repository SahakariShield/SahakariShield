"""Initial SahakariShield tenant, ledger, loan and compliance schema.

Revision ID: 0001_schema
Revises:
Create Date: 2026-12-25
"""
from alembic import op

revision = "0001_schema"
down_revision = None
branch_labels = None
depends_on = None


UPGRADE_SQL = [
    "CREATE EXTENSION IF NOT EXISTS pgcrypto",
    """
    DO $$
    BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sahakari_app') THEN
            CREATE ROLE sahakari_app LOGIN PASSWORD 'sahakari_app_dev_password';
        END IF;
    END
    $$
    """,
    """
    CREATE TABLE cooperatives (
        coop_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name VARCHAR(200) NOT NULL,
        tenant_type VARCHAR(20) NOT NULL
            CHECK (tenant_type IN ('SACCOS', 'AAMA_SAMUHA')),
        primary_capital_paisa BIGINT NOT NULL DEFAULT 0 CHECK (primary_capital_paisa >= 0),
        day_end_closed_date DATE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE users (
        user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        coop_id UUID NOT NULL REFERENCES cooperatives(coop_id) ON DELETE RESTRICT,
        role VARCHAR(30) NOT NULL
            CHECK (role IN ('TELLER', 'MANAGER', 'ASC_AUDITOR', 'DEPOSITOR', 'AAMA_ADMIN')),
        email VARCHAR(320) NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT uq_users_coop_email UNIQUE (coop_id, email),
        CONSTRAINT uq_users_user_coop UNIQUE (user_id, coop_id)
    )
    """,
    """
    CREATE TABLE members (
        member_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        coop_id UUID NOT NULL REFERENCES cooperatives(coop_id) ON DELETE RESTRICT,
        full_name VARCHAR(200) NOT NULL,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        household_id VARCHAR(100),
        phone_hash VARCHAR(128),
        bank_acct_hash VARCHAR(128),
        is_director BOOLEAN NOT NULL DEFAULT FALSE,
        is_ceo BOOLEAN NOT NULL DEFAULT FALSE,
        regular_savings_paisa BIGINT NOT NULL DEFAULT 0 CHECK (regular_savings_paisa >= 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT uq_members_member_coop UNIQUE (member_id, coop_id)
    )
    """,
    """
    CREATE TABLE ledger_entries (
        ledger_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        coop_id UUID NOT NULL REFERENCES cooperatives(coop_id) ON DELETE RESTRICT,
        seq_no BIGINT NOT NULL CHECK (seq_no > 0),
        business_date DATE NOT NULL,
        entry_type VARCHAR(40) NOT NULL,
        channel VARCHAR(40) NOT NULL,
        member_id UUID,
        amount_paisa BIGINT NOT NULL CHECK (amount_paisa > 0),
        reverses_entry_id UUID REFERENCES ledger_entries(ledger_id) ON DELETE RESTRICT,
        maker_user_id UUID NOT NULL,
        checker_user_id UUID NOT NULL,
        payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        prev_hash VARCHAR(64),
        entry_hash VARCHAR(64) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT ck_ledger_maker_checker CHECK (checker_user_id <> maker_user_id),
        CONSTRAINT uq_ledger_coop_seq UNIQUE (coop_id, seq_no),
        CONSTRAINT uq_ledger_coop_prev_hash UNIQUE (coop_id, prev_hash),
        CONSTRAINT fk_ledger_member_tenant FOREIGN KEY (member_id, coop_id)
            REFERENCES members(member_id, coop_id) ON DELETE RESTRICT,
        CONSTRAINT fk_ledger_maker_tenant FOREIGN KEY (maker_user_id, coop_id)
            REFERENCES users(user_id, coop_id) ON DELETE RESTRICT,
        CONSTRAINT fk_ledger_checker_tenant FOREIGN KEY (checker_user_id, coop_id)
            REFERENCES users(user_id, coop_id) ON DELETE RESTRICT
    )
    """,
    """
    CREATE TABLE merkle_anchors (
        anchor_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        coop_id UUID NOT NULL REFERENCES cooperatives(coop_id) ON DELETE RESTRICT,
        batch_date DATE NOT NULL,
        seq_from BIGINT NOT NULL,
        seq_to BIGINT NOT NULL,
        leaf_count BIGINT NOT NULL CHECK (leaf_count >= 0),
        merkle_root_hex VARCHAR(128) NOT NULL,
        ed25519_sig_hex VARCHAR(256) NOT NULL,
        witness_type VARCHAR(40) NOT NULL,
        witness_token_b64 TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT ck_anchor_sequence CHECK (seq_to >= seq_from),
        CONSTRAINT uq_anchor_coop_date UNIQUE (coop_id, batch_date)
    )
    """,
    """
    CREATE TABLE loans (
        loan_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        coop_id UUID NOT NULL REFERENCES cooperatives(coop_id) ON DELETE RESTRICT,
        borrower_id UUID NOT NULL,
        principal_paisa BIGINT NOT NULL CHECK (principal_paisa > 0),
        interest_rate_bps INTEGER NOT NULL CHECK (interest_rate_bps >= 0),
        sector VARCHAR(100) NOT NULL,
        is_secured BOOLEAN NOT NULL DEFAULT FALSE,
        collateral_parcel_id VARCHAR(100),
        ltv_bps INTEGER CHECK (ltv_bps IS NULL OR ltv_bps >= 0),
        guarantor_1_id UUID,
        guarantor_2_id UUID,
        disbursed_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT fk_loan_borrower_tenant FOREIGN KEY (borrower_id, coop_id)
            REFERENCES members(member_id, coop_id) ON DELETE RESTRICT,
        CONSTRAINT fk_loan_guarantor_1_tenant FOREIGN KEY (guarantor_1_id, coop_id)
            REFERENCES members(member_id, coop_id) ON DELETE RESTRICT,
        CONSTRAINT fk_loan_guarantor_2_tenant FOREIGN KEY (guarantor_2_id, coop_id)
            REFERENCES members(member_id, coop_id) ON DELETE RESTRICT
    )
    """,
    """
    CREATE TABLE loan_repayments (
        repayment_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        coop_id UUID NOT NULL REFERENCES cooperatives(coop_id) ON DELETE RESTRICT,
        loan_id UUID NOT NULL REFERENCES loans(loan_id) ON DELETE RESTRICT,
        due_date DATE NOT NULL,
        due_principal_paisa BIGINT NOT NULL DEFAULT 0 CHECK (due_principal_paisa >= 0),
        due_interest_paisa BIGINT NOT NULL DEFAULT 0 CHECK (due_interest_paisa >= 0),
        paid_at TIMESTAMPTZ,
        paid_ledger_id UUID REFERENCES ledger_entries(ledger_id) ON DELETE RESTRICT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE TABLE policy_rules (
        rule_code VARCHAR(80) NOT NULL,
        version_tag VARCHAR(40) NOT NULL,
        coop_id UUID REFERENCES cooperatives(coop_id) ON DELETE RESTRICT,
        applies_to_tenant_type VARCHAR(20)
            CHECK (applies_to_tenant_type IS NULL OR applies_to_tenant_type IN ('SACCOS', 'AAMA_SAMUHA')),
        severity VARCHAR(20) NOT NULL,
        params_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        legal_citation TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (rule_code, version_tag)
    )
    """,
    """
    CREATE TABLE bank_statement_rows (
        row_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        coop_id UUID NOT NULL REFERENCES cooperatives(coop_id) ON DELETE RESTRICT,
        txn_date DATE NOT NULL,
        bank_ref VARCHAR(160) NOT NULL,
        direction VARCHAR(10) NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
        amount_paisa BIGINT NOT NULL CHECK (amount_paisa > 0),
        matched_ledger_id UUID REFERENCES ledger_entries(ledger_id) ON DELETE RESTRICT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT uq_bank_row_coop_ref UNIQUE (coop_id, bank_ref)
    )
    """,
    """
    CREATE TABLE compliance_alerts (
        alert_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        coop_id UUID NOT NULL REFERENCES cooperatives(coop_id) ON DELETE RESTRICT,
        source_tier VARCHAR(40) NOT NULL,
        risk_score NUMERIC(6, 5) NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 1),
        triage_band VARCHAR(20) NOT NULL,
        linked_ledger_ids UUID[] NOT NULL DEFAULT ARRAY[]::uuid[],
        explanation_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
        status VARCHAR(40) NOT NULL DEFAULT 'OPEN',
        verdict_ledger_id UUID REFERENCES ledger_entries(ledger_id) ON DELETE RESTRICT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
    """,
    "CREATE INDEX ix_users_coop_role ON users (coop_id, role)",
    "CREATE INDEX ix_members_coop_household ON members (coop_id, household_id)",
    "CREATE INDEX ix_ledger_coop_business_date ON ledger_entries (coop_id, business_date)",
    "CREATE INDEX ix_loans_coop_borrower ON loans (coop_id, borrower_id)",
    "CREATE INDEX ix_repayments_coop_due_date ON loan_repayments (coop_id, due_date)",
    "CREATE INDEX ix_bank_rows_coop_date ON bank_statement_rows (coop_id, txn_date)",
    "CREATE INDEX ix_alerts_coop_status ON compliance_alerts (coop_id, status)",
    """
    CREATE OR REPLACE FUNCTION reject_append_only_mutation()
    RETURNS TRIGGER AS $$
    BEGIN
        RAISE EXCEPTION '% is append-only; UPDATE and DELETE are prohibited', TG_TABLE_NAME
            USING ERRCODE = '55000';
    END;
    $$ LANGUAGE plpgsql
    """,
    """
    CREATE TRIGGER trg_ledger_entries_append_only
    BEFORE UPDATE OR DELETE ON ledger_entries
    FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation()
    """,
    """
    CREATE TRIGGER trg_merkle_anchors_append_only
    BEFORE UPDATE OR DELETE ON merkle_anchors
    FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation()
    """,
    """
    DO $$
    DECLARE
        tenant_table TEXT;
    BEGIN
        FOREACH tenant_table IN ARRAY ARRAY[
            'cooperatives', 'users', 'members', 'ledger_entries',
            'merkle_anchors', 'loans', 'loan_repayments',
            'policy_rules', 'bank_statement_rows', 'compliance_alerts'
        ]
        LOOP
            EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tenant_table);
            EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tenant_table);
        END LOOP;
    END
    $$
    """,
    """
    DO $$
    DECLARE
        tenant_table TEXT;
    BEGIN
        FOREACH tenant_table IN ARRAY ARRAY[
            'cooperatives', 'users', 'members', 'ledger_entries',
            'merkle_anchors', 'loans', 'loan_repayments',
            'bank_statement_rows', 'compliance_alerts'
        ]
        LOOP
            EXECUTE format(
                'CREATE POLICY tenant_isolation ON %I USING (coop_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (coop_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)',
                tenant_table
            );
        END LOOP;
        CREATE POLICY tenant_or_global_policy_rules ON policy_rules
            USING (
                coop_id IS NULL OR
                coop_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
            )
            WITH CHECK (
                coop_id IS NULL OR
                coop_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
            );
    END
    $$
    """,
    """DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO sahakari_app', current_database()); END $$""",
    "GRANT USAGE ON SCHEMA public TO sahakari_app",
    "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sahakari_app",
    "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sahakari_app",
]


def upgrade() -> None:
    for statement in UPGRADE_SQL:
        op.execute(statement)


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS compliance_alerts CASCADE")
    op.execute("DROP TABLE IF EXISTS bank_statement_rows CASCADE")
    op.execute("DROP TABLE IF EXISTS policy_rules CASCADE")
    op.execute("DROP TABLE IF EXISTS loan_repayments CASCADE")
    op.execute("DROP TABLE IF EXISTS loans CASCADE")
    op.execute("DROP TABLE IF EXISTS merkle_anchors CASCADE")
    op.execute("DROP TABLE IF EXISTS ledger_entries CASCADE")
    op.execute("DROP TABLE IF EXISTS members CASCADE")
    op.execute("DROP TABLE IF EXISTS users CASCADE")
    op.execute("DROP TABLE IF EXISTS cooperatives CASCADE")
    op.execute("DROP FUNCTION IF EXISTS reject_append_only_mutation() CASCADE")
