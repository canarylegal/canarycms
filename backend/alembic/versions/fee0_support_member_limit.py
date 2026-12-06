"""Order and cap support lists: position on a team and on a matter."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "fee0_support_member_limit"
down_revision = "fed0_matter_support"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "user_team_member",
        sa.Column("position", sa.SmallInteger(), nullable=False, server_default="1"),
    )
    op.add_column(
        "case_support_member",
        sa.Column("position", sa.SmallInteger(), nullable=False, server_default="1"),
    )
    op.execute(
        """
        UPDATE user_team_member AS member
        SET position = ranked.rn
        FROM (
            SELECT owner_user_id, member_user_id,
                   row_number() OVER (PARTITION BY owner_user_id ORDER BY member_user_id) AS rn
            FROM user_team_member
        ) AS ranked
        WHERE member.owner_user_id = ranked.owner_user_id
          AND member.member_user_id = ranked.member_user_id
        """
    )
    op.execute(
        """
        UPDATE case_support_member AS member
        SET position = ranked.rn
        FROM (
            SELECT case_id, user_id,
                   row_number() OVER (PARTITION BY case_id ORDER BY user_id) AS rn
            FROM case_support_member
        ) AS ranked
        WHERE member.case_id = ranked.case_id
          AND member.user_id = ranked.user_id
        """
    )
    op.create_unique_constraint("uq_user_team_position", "user_team_member", ["owner_user_id", "position"])
    op.create_unique_constraint("uq_case_support_position", "case_support_member", ["case_id", "position"])


def downgrade() -> None:
    op.drop_constraint("uq_case_support_position", "case_support_member", type_="unique")
    op.drop_constraint("uq_user_team_position", "user_team_member", type_="unique")
    op.drop_column("case_support_member", "position")
    op.drop_column("user_team_member", "position")
