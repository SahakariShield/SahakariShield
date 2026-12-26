"""Persist maker-created transaction drafts for independent checker approval.

Revision ID: 0006_transaction_drafts
Revises: 0005_versioned_ledger_hash
"""
from alembic import op

revision = "0006_transaction_drafts"
down_revision = "0005_versioned_ledger_hash"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE transaction_drafts (
            draft_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            coop_id UUID NOT NULL REFERENCES cooperatives(coop_id) ON DELETE RESTRICT,
            maker_user_id UUID NOT NULL,
            checker_user_id UUID,
            reference_no VARCHAR(64) NOT NULL,
            transaction_json JSONB NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                CHECK (status IN ('PENDING', 'COMMITTED', 'REJECTED')),
            ledger_id UUID REFERENCES ledger_entries(ledger_id) ON DELETE RESTRICT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            decided_at TIMESTAMPTZ,
            CONSTRAINT fk_transaction_draft_maker_tenant
                FOREIGN KEY (maker_user_id, coop_id) REFERENCES users(user_id, coop_id) ON DELETE RESTRICT,
            CONSTRAINT fk_transaction_draft_checker_tenant
                FOREIGN KEY (checker_user_id, coop_id) REFERENCES users(user_id, coop_id) ON DELETE RESTRICT,
            CONSTRAINT ck_transaction_draft_checker_differs
                CHECK (checker_user_id IS NULL OR checker_user_id <> maker_user_id)
        )
    """)
    op.execute("CREATE INDEX ix_transaction_drafts_pending ON transaction_drafts (coop_id, status, created_at)")
    op.execute("CREATE UNIQUE INDEX uq_transaction_draft_pending_reference ON transaction_drafts (coop_id, reference_no) WHERE status = 'PENDING'")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS transaction_drafts")
