"""Complete remaining statutory field checks and payroll employer metadata.

Revision ID: 0004_statutory_constraints
Revises: 0003_statutory_gate
"""
from alembic import op

revision = "0004_statutory_constraints"
down_revision = "0003_statutory_gate"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE payroll_verifications
        ADD COLUMN IF NOT EXISTS employer_name VARCHAR(255) NOT NULL DEFAULT ''
    """)
    op.execute("""
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_users_phone_format') THEN
            ALTER TABLE users ADD CONSTRAINT ck_users_phone_format
              CHECK (phone IS NULL OR phone ~ '^(98|97)[0-9]{8}$');
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_members_phone_format') THEN
            ALTER TABLE members ADD CONSTRAINT ck_members_phone_format
              CHECK (phone IS NULL OR phone ~ '^(98|97)[0-9]{8}$');
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_ledger_guarantor_role') THEN
            ALTER TABLE ledger_entries ADD CONSTRAINT ck_ledger_guarantor_role
              CHECK (guarantor_role IN ('NONE', 'PEER_MEMBER', 'BOARD_DIRECTOR'));
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_ledger_collateral_type') THEN
            ALTER TABLE ledger_entries ADD CONSTRAINT ck_ledger_collateral_type
              CHECK (collateral_type IN ('NONE', 'PEER_GUARANTEE', 'SAVINGS_BACKED', 'LAND_PROPERTY', 'GOLD_SILVER'));
          END IF;
        END
        $$;
    """)


def downgrade() -> None:
    op.execute("ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ck_ledger_collateral_type")
    op.execute("ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ck_ledger_guarantor_role")
    op.execute("ALTER TABLE members DROP CONSTRAINT IF EXISTS ck_members_phone_format")
    op.execute("ALTER TABLE users DROP CONSTRAINT IF EXISTS ck_users_phone_format")
    op.execute("ALTER TABLE payroll_verifications DROP COLUMN IF EXISTS employer_name")
