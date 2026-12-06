"""Thunderbird polls a handoff secret instead of being launched by the browser."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "fei0_mail_plugin_handoff"
down_revision = "feh0_notification_routing"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "mail_plugin_handoff",
        sa.Column("state", sa.String(length=128), nullable=False),
        sa.Column("client", sa.String(length=32), nullable=False),
        sa.Column("poll_secret_sha256", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("state"),
    )


def downgrade() -> None:
    op.drop_table("mail_plugin_handoff")
