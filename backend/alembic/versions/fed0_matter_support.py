"""Support staff on a matter, and each fee earner's default team."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "fed0_matter_support"
down_revision = "fec0_file_edit_lock_request"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "user_team_member",
        sa.Column("owner_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("member_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.ForeignKeyConstraint(["member_user_id"], ["user.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["owner_user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("owner_user_id", "member_user_id"),
        sa.UniqueConstraint("owner_user_id", "member_user_id", name="uq_user_team_member"),
    )
    op.create_table(
        "case_support_member",
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.ForeignKeyConstraint(["case_id"], ["case.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("case_id", "user_id"),
        sa.UniqueConstraint("case_id", "user_id", name="uq_case_support_member"),
    )


def downgrade() -> None:
    op.drop_table("case_support_member")
    op.drop_table("user_team_member")
