"""Introduce explicit ledger hash versions without rewriting historical hashes.

Revision ID: 0005_versioned_ledger_hash
Revises: 0004_statutory_constraints
"""
from alembic import op

revision = "0005_versioned_ledger_hash"
down_revision = "0004_statutory_constraints"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE ledger_entries
        ADD COLUMN IF NOT EXISTS hash_version VARCHAR(32) NOT NULL DEFAULT 'legacy-v1'
    """)
    op.execute("""
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_ledger_hash_version') THEN
            ALTER TABLE ledger_entries ADD CONSTRAINT ck_ledger_hash_version
              CHECK (hash_version IN ('legacy-v1', 'v2-expanded'));
          END IF;
        END
        $$;
    """)


def downgrade() -> None:
    op.execute("ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ck_ledger_hash_version")
    op.execute("ALTER TABLE ledger_entries DROP COLUMN IF EXISTS hash_version")
