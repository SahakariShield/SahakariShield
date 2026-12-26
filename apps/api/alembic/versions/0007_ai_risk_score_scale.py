"""Store AI risk scores on the documented 0-100 scale."""
from alembic import op
import sqlalchemy as sa

revision = "0007_ai_risk_score_scale"
down_revision = "0006_transaction_drafts"
branch_labels = None
depends_on = None

def upgrade() -> None:
    op.alter_column(
        "compliance_alerts", "risk_score",
        existing_type=sa.Numeric(6, 5),
        type_=sa.Numeric(5, 2),
        existing_nullable=False,
        postgresql_using="risk_score::numeric(5,2)",
    )

def downgrade() -> None:
    op.alter_column(
        "compliance_alerts", "risk_score",
        existing_type=sa.Numeric(5, 2),
        type_=sa.Numeric(6, 5),
        existing_nullable=False,
        postgresql_using="LEAST(risk_score, 9.99999)::numeric(6,5)",
    )
