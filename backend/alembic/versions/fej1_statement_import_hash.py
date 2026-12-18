"""Prevent exact duplicate statement imports without guessing legacy source hashes."""
from alembic import op
import sqlalchemy as sa
revision = "fej1_statement_import_hash"
down_revision = "fej0_firm_support_contact"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("bank_statement_import", sa.Column("content_sha256", sa.String(64), nullable=True))
    op.create_unique_constraint("uq_statement_import_content", "bank_statement_import", ["firm_bank_account_id", "content_sha256"])


def downgrade():
    op.drop_constraint("uq_statement_import_content", "bank_statement_import", type_="unique")
    op.drop_column("bank_statement_import", "content_sha256")
