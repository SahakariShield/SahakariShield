"""Add statutory handoff fields and idempotent voucher references.

Revision ID: 0003_statutory_gate
Revises: 0002_integrations
"""
from alembic import op

revision = "0003_statutory_gate"
down_revision = "0002_integrations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE cooperatives
          ADD COLUMN slug VARCHAR(64),
          ADD COLUMN name_en VARCHAR(255),
          ADD COLUMN name_ne VARCHAR(255),
          ADD COLUMN reg_no VARCHAR(100),
          ADD COLUMN total_deposits_paisa BIGINT NOT NULL DEFAULT 0 CHECK (total_deposits_paisa >= 0),
          ADD COLUMN liquid_reserve_paisa BIGINT NOT NULL DEFAULT 0 CHECK (liquid_reserve_paisa >= 0),
          ADD COLUMN npl_pct NUMERIC(5,2) NOT NULL DEFAULT 0.00 CHECK (npl_pct >= 0 AND npl_pct <= 100)
    """)
    op.execute("""
        UPDATE cooperatives
        SET slug = 'coop-' || replace(coop_id::text, '-', ''),
            name_en = name, name_ne = name,
            reg_no = 'LEGACY-' || replace(coop_id::text, '-', '')
        WHERE slug IS NULL
    """)
    op.execute("ALTER TABLE cooperatives ALTER COLUMN slug SET NOT NULL")
    op.execute("ALTER TABLE cooperatives ALTER COLUMN name_en SET NOT NULL")
    op.execute("ALTER TABLE cooperatives ALTER COLUMN name_ne SET NOT NULL")
    op.execute("ALTER TABLE cooperatives ALTER COLUMN reg_no SET NOT NULL")
    op.execute("CREATE UNIQUE INDEX uq_cooperatives_slug ON cooperatives(slug)")
    op.execute("CREATE UNIQUE INDEX uq_cooperatives_reg_no ON cooperatives(reg_no)")

    op.execute("""
        ALTER TABLE members
          ADD COLUMN full_name_en VARCHAR(255),
          ADD COLUMN full_name_ne VARCHAR(255),
          ADD COLUMN phone VARCHAR(15),
          ADD COLUMN email VARCHAR(255),
          ADD COLUMN active_debt_paisa BIGINT NOT NULL DEFAULT 0 CHECK (active_debt_paisa >= 0),
          ADD COLUMN share_capital_paisa BIGINT NOT NULL DEFAULT 0 CHECK (share_capital_paisa >= 0),
          ADD COLUMN credit_score INTEGER NOT NULL DEFAULT 700 CHECK (credit_score BETWEEN 300 AND 850)
    """)
    op.execute("UPDATE members SET full_name_en = full_name WHERE full_name_en IS NULL")
    op.execute("ALTER TABLE members ALTER COLUMN full_name_en SET NOT NULL")
    op.execute("CREATE UNIQUE INDEX uq_members_phone ON members(phone) WHERE phone IS NOT NULL")
    op.execute("CREATE UNIQUE INDEX uq_members_email ON members(email) WHERE email IS NOT NULL")
    op.execute("""
        ALTER TABLE members ADD CONSTRAINT ck_members_phone_format
        CHECK (phone IS NULL OR phone ~ '^(98|97)[0-9]{8}$')
    """)

    op.execute("ALTER TABLE users ADD COLUMN phone VARCHAR(15)")
    op.execute("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check")
    op.execute("""
        ALTER TABLE users ADD CONSTRAINT users_role_check
        CHECK (role IN ('DEPOSITOR', 'TELLER', 'MANAGER', 'ASC_AUDITOR', 'AAMA_ADMIN', 'BOARD_DIRECTOR'))
    """)
    op.execute("CREATE UNIQUE INDEX uq_users_phone ON users(phone) WHERE phone IS NOT NULL")
    op.execute("""
        ALTER TABLE users ADD CONSTRAINT ck_users_phone_format
        CHECK (phone IS NULL OR phone ~ '^(98|97)[0-9]{8}$')
    """)
    op.execute("ALTER TABLE users ALTER COLUMN email DROP NOT NULL")

    op.execute("""
        ALTER TABLE merkle_anchors
        ADD COLUMN anchored_by UUID
    """)
    op.execute("""
        ALTER TABLE merkle_anchors
        ADD CONSTRAINT fk_anchor_staff_tenant
        FOREIGN KEY (anchored_by, coop_id)
        REFERENCES users(user_id, coop_id) ON DELETE RESTRICT
    """)

    op.execute("""
        ALTER TABLE ledger_entries
          ADD COLUMN transaction_id VARCHAR(40),
          ADD COLUMN reference_no VARCHAR(64),
          ADD COLUMN purpose TEXT,
          ADD COLUMN guarantor_role VARCHAR(32) NOT NULL DEFAULT 'NONE',
          ADD COLUMN guarantor_member_id UUID,
          ADD COLUMN interest_spread_pct NUMERIC(4,2),
          ADD COLUMN tenure_months INTEGER,
          ADD COLUMN collateral_type VARCHAR(32) NOT NULL DEFAULT 'NONE'
    """)
    op.execute("""
        UPDATE ledger_entries
        SET transaction_id = 'LEGACY-' || replace(ledger_id::text, '-', ''),
            reference_no = 'LEGACY-' || replace(ledger_id::text, '-', ''),
            purpose = COALESCE(payload_json->>'purpose', entry_type)
        WHERE transaction_id IS NULL OR reference_no IS NULL OR purpose IS NULL
    """)
    op.execute("ALTER TABLE ledger_entries ALTER COLUMN transaction_id SET NOT NULL")
    op.execute("ALTER TABLE ledger_entries ALTER COLUMN reference_no SET NOT NULL")
    op.execute("ALTER TABLE ledger_entries ALTER COLUMN purpose SET NOT NULL")
    op.execute("CREATE UNIQUE INDEX uq_ledger_transaction_id ON ledger_entries(transaction_id)")
    op.execute("CREATE UNIQUE INDEX uq_ledger_reference_no ON ledger_entries(reference_no)")
    op.execute("""
        ALTER TABLE ledger_entries
        ADD CONSTRAINT fk_ledger_guarantor_tenant
        FOREIGN KEY (guarantor_member_id, coop_id)
        REFERENCES members(member_id, coop_id) ON DELETE RESTRICT
    """)
    op.execute("""
        ALTER TABLE ledger_entries
        ADD CONSTRAINT ck_ledger_interest_spread
        CHECK (interest_spread_pct IS NULL OR interest_spread_pct BETWEEN 0 AND 6.00)
    """)
    op.execute("""
        ALTER TABLE ledger_entries
        ADD CONSTRAINT ck_ledger_guarantor_role
        CHECK (guarantor_role IN ('NONE', 'PEER_MEMBER', 'BOARD_DIRECTOR'))
    """)
    op.execute("""
        ALTER TABLE ledger_entries
        ADD CONSTRAINT ck_ledger_collateral_type
        CHECK (collateral_type IN ('NONE', 'PEER_GUARANTEE', 'SAVINGS_BACKED', 'LAND_PROPERTY', 'GOLD_SILVER'))
    """)
    op.execute("""
        ALTER TABLE ledger_entries
        ADD CONSTRAINT ck_ledger_tenure_positive
        CHECK (tenure_months IS NULL OR tenure_months > 0)
    """)
    op.execute("""
        ALTER TABLE ledger_entries
        ADD CONSTRAINT ck_ledger_guarantor_not_self
        CHECK (guarantor_member_id IS NULL OR member_id IS NULL OR guarantor_member_id <> member_id)
    """)
    op.execute("ALTER TABLE payroll_verifications ADD COLUMN employer_name VARCHAR(255) NOT NULL DEFAULT ''")
    op.execute("""
        ALTER TABLE loans
        ADD COLUMN tenure_months INTEGER CHECK (tenure_months IS NULL OR tenure_months > 0)
    """)
    op.execute("REVOKE UPDATE, DELETE ON TABLE ledger_entries FROM sahakari_app")


def downgrade() -> None:
    op.execute("GRANT UPDATE, DELETE ON TABLE ledger_entries TO sahakari_app")
    op.execute("ALTER TABLE loans DROP COLUMN IF EXISTS tenure_months")
    op.execute("ALTER TABLE payroll_verifications DROP COLUMN IF EXISTS employer_name")
    op.execute("ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ck_ledger_collateral_type")
    op.execute("ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ck_ledger_guarantor_role")
    op.execute("ALTER TABLE users DROP CONSTRAINT IF EXISTS ck_users_phone_format")
    op.execute("ALTER TABLE members DROP CONSTRAINT IF EXISTS ck_members_phone_format")
    op.execute("ALTER TABLE merkle_anchors DROP CONSTRAINT IF EXISTS fk_anchor_staff_tenant")
    op.execute("ALTER TABLE merkle_anchors DROP COLUMN IF EXISTS anchored_by")
    op.execute("ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ck_ledger_guarantor_not_self")
    op.execute("ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ck_ledger_tenure_positive")
    op.execute("ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ck_ledger_interest_spread")
    op.execute("ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS fk_ledger_guarantor_tenant")
    op.execute("DROP INDEX IF EXISTS uq_ledger_reference_no")
    op.execute("DROP INDEX IF EXISTS uq_ledger_transaction_id")
    op.execute("""
        ALTER TABLE ledger_entries
          DROP COLUMN IF EXISTS transaction_id,
          DROP COLUMN IF EXISTS reference_no,
          DROP COLUMN IF EXISTS purpose,
          DROP COLUMN IF EXISTS guarantor_role,
          DROP COLUMN IF EXISTS guarantor_member_id,
          DROP COLUMN IF EXISTS interest_spread_pct,
          DROP COLUMN IF EXISTS tenure_months,
          DROP COLUMN IF EXISTS collateral_type
    """)
    op.execute("DROP INDEX IF EXISTS uq_users_phone")
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS phone")
    op.execute("ALTER TABLE users ALTER COLUMN email SET NOT NULL")
    op.execute("DROP INDEX IF EXISTS uq_members_phone")
    op.execute("DROP INDEX IF EXISTS uq_members_email")
    op.execute("""
        ALTER TABLE members
          DROP COLUMN IF EXISTS full_name_en,
          DROP COLUMN IF EXISTS full_name_ne,
          DROP COLUMN IF EXISTS phone,
          DROP COLUMN IF EXISTS email,
          DROP COLUMN IF EXISTS active_debt_paisa,
          DROP COLUMN IF EXISTS share_capital_paisa,
          DROP COLUMN IF EXISTS credit_score
    """)
    op.execute("DROP INDEX IF EXISTS uq_cooperatives_slug")
    op.execute("DROP INDEX IF EXISTS uq_cooperatives_reg_no")
    op.execute("""
        ALTER TABLE cooperatives
          DROP COLUMN IF EXISTS slug,
          DROP COLUMN IF EXISTS name_en,
          DROP COLUMN IF EXISTS name_ne,
          DROP COLUMN IF EXISTS reg_no,
          DROP COLUMN IF EXISTS total_deposits_paisa,
          DROP COLUMN IF EXISTS liquid_reserve_paisa,
          DROP COLUMN IF EXISTS npl_pct
    """)
