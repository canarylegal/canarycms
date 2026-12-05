"""A request that the holder of a document edit lock release it."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "fec0_file_edit_lock_request"
down_revision = "feb0_matter_creation_key"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "file_edit_lock_request",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("file_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("session_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("requester_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("holder_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("requester_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["case_id"], ["case.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["file_id"], ["file.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["holder_user_id"], ["user.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["requester_user_id"], ["user.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["session_id"], ["file_edit_session.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_file_edit_lock_request_file_id", "file_edit_lock_request", ["file_id"])
    op.create_index("ix_file_edit_lock_request_holder_user_id", "file_edit_lock_request", ["holder_user_id"])
    op.create_index("ix_file_edit_lock_request_requester_user_id", "file_edit_lock_request", ["requester_user_id"])


def downgrade() -> None:
    op.drop_index("ix_file_edit_lock_request_requester_user_id", table_name="file_edit_lock_request")
    op.drop_index("ix_file_edit_lock_request_holder_user_id", table_name="file_edit_lock_request")
    op.drop_index("ix_file_edit_lock_request_file_id", table_name="file_edit_lock_request")
    op.drop_table("file_edit_lock_request")
