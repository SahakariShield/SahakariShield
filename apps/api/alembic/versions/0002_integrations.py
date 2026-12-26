"""Member linkage, payroll proof storage, and signed-verdict ledger entries.

Revision ID: 0002_integrations
Revises: 0001_schema
"""
from alembic import op

revision = "0002_integrations"
down_revision = "0001_schema"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE users ADD COLUMN member_id UUID")
    op.execute(
        """
        ALTER TABLE users
        ADD CONSTRAINT fk_users_member_tenant
        FOREIGN KEY (member_id, coop_id) REFERENCES members(member_id, coop_id)
        ON DELETE RESTRICT
        """
    )
    op.execute(
        """
        CREATE TABLE payroll_verifications (
            verification_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            coop_id UUID NOT NULL REFERENCES cooperatives(coop_id) ON DELETE RESTRICT,
            member_id UUID NOT NULL,
            niural_proof_id VARCHAR(160) NOT NULL,
            proof_sha256 VARCHAR(64) NOT NULL,
            period_start DATE NOT NULL,
            period_end DATE NOT NULL,
            gross_income_paisa BIGINT NOT NULL CHECK (gross_income_paisa > 0),
            verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            CONSTRAINT uq_payroll_coop_proof UNIQUE (coop_id, niural_proof_id),
            CONSTRAINT ck_payroll_period CHECK (period_end >= period_start),
            CONSTRAINT fk_payroll_member_tenant FOREIGN KEY (member_id, coop_id)
                REFERENCES members(member_id, coop_id) ON DELETE RESTRICT
        )
        """
    )
    op.execute("ALTER TABLE payroll_verifications ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE payroll_verifications FORCE ROW LEVEL SECURITY")
    op.execute(
        """
        CREATE POLICY tenant_isolation ON payroll_verifications
        USING (coop_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
        WITH CHECK (coop_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
        """
    )
    op.execute(
        """
        ALTER TABLE ledger_entries
        DROP CONSTRAINT IF EXISTS ledger_entries_amount_paisa_check
        """
    )
    op.execute(
        """
        ALTER TABLE ledger_entries
        ADD CONSTRAINT ck_ledger_amount_positive_or_verdict
        CHECK (amount_paisa > 0 OR (entry_type = 'ASC_VERDICT' AND amount_paisa = 0))
        """
    )
    op.execute(
        """
        ALTER TABLE ledger_entries
        DROP CONSTRAINT IF EXISTS ck_ledger_maker_checker
        """
    )
    op.execute(
        """
        ALTER TABLE ledger_entries
        ADD CONSTRAINT ck_ledger_maker_checker
        CHECK (entry_type = 'ASC_VERDICT' OR checker_user_id <> maker_user_id)
        """
    )
    op.execute(
        """
        INSERT INTO policy_rules
            (rule_code, version_tag, applies_to_tenant_type, severity, params_jsonb)
        VALUES
            ('SINGLE_OBLIGOR_CAP', 'baseline-1', 'SACCOS', 'BLOCK',
             '{"cap_bps": 1500}'::jsonb),
            ('DIRECTOR_GUARANTOR_BAN', 'baseline-1', 'SACCOS', 'BLOCK',
             '{"prohibit_director_guarantor": true}'::jsonb)
        ON CONFLICT (rule_code, version_tag) DO NOTHING
        """
    )
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON payroll_verifications TO sahakari_app")
    op.execute(
        "ALTER DEFAULT PRIVILEGES IN SCHEMA public "
        "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sahakari_app"
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS payroll_verifications CASCADE")
    op.execute("ALTER TABLE users DROP CONSTRAINT IF EXISTS fk_users_member_tenant")
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS member_id")
    op.execute("ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ck_ledger_amount_positive_or_verdict")
    op.execute("ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ck_ledger_maker_checker")
    op.execute(
        "ALTER TABLE ledger_entries ADD CONSTRAINT ck_ledger_maker_checker "
        "CHECK (checker_user_id <> maker_user_id)"
    )
    op.execute(
        "ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_amount_paisa_check "
        "CHECK (amount_paisa > 0)"
    )
    op.execute(
        "DELETE FROM policy_rules WHERE version_tag = 'baseline-1' "
        "AND rule_code IN ('SINGLE_OBLIGOR_CAP', 'DIRECTOR_GUARANTOR_BAN')"
    )
