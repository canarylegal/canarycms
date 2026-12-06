"""Add Run reports to permission categories. Existing categories keep reports."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "fef0_perm_reports"
down_revision = "fee0_support_member_limit"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "user_permission_category",
        sa.Column("perm_reports", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.execute("UPDATE user_permission_category SET perm_reports = true")


def downgrade() -> None:
    op.drop_column("user_permission_category", "perm_reports")
