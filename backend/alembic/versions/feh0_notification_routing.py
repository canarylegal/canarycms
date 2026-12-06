"""Staff notification channel and per-matter Portal audience."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "feh0_notification_routing"
down_revision = "feg0_support_whitelist"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "user",
        sa.Column("notification_channel", sa.String(length=16), nullable=False, server_default="both"),
    )
    op.create_table(
        "case_notification_audience",
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("menu_key", sa.String(length=40), nullable=False),
        sa.Column("notify_fee_earner", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("notify_support", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("notify_process_owner", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.ForeignKeyConstraint(["case_id"], ["case.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("case_id", "menu_key"),
    )
    op.create_table(
        "staff_app_notification",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("case_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("kind", sa.String(length=80), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("dismissed_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["case_id"], ["case.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_staff_app_notification_user_id", "staff_app_notification", ["user_id"])
    op.execute(
        """
        INSERT INTO case_notification_audience (
            case_id, menu_key, notify_fee_earner, notify_support, notify_process_owner
        )
        SELECT
            recipient.case_id,
            'portal',
            BOOL_OR(recipient.user_id = matter.fee_earner_user_id),
            BOOL_OR(
                EXISTS (
                    SELECT 1 FROM case_support_member AS support
                    WHERE support.case_id = recipient.case_id
                      AND support.user_id = recipient.user_id
                )
            ),
            false
        FROM case_portal_staff_recipient AS recipient
        JOIN "case" AS matter ON matter.id = recipient.case_id
        GROUP BY recipient.case_id
        """
    )


def downgrade() -> None:
    op.drop_index("ix_staff_app_notification_user_id", table_name="staff_app_notification")
    op.drop_table("staff_app_notification")
    op.drop_table("case_notification_audience")
    op.drop_column("user", "notification_channel")
