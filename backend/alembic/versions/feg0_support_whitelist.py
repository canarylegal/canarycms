"""Include current support staff on whitelist matters."""

from __future__ import annotations

from alembic import op

revision = "feg0_support_whitelist"
down_revision = "fef0_perm_reports"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        INSERT INTO case_access_rule (id, case_id, user_id, mode, created_at)
        SELECT gen_random_uuid(), support.case_id, support.user_id, 'allow', now()
        FROM case_support_member AS support
        JOIN "case" AS matter ON matter.id = support.case_id
        WHERE matter.lock_mode = 'allow_list'
          AND support.user_id IS DISTINCT FROM matter.fee_earner_user_id
          AND NOT EXISTS (
            SELECT 1 FROM case_access_rule AS rule
            WHERE rule.case_id = support.case_id AND rule.user_id = support.user_id
          )
        """
    )


def downgrade() -> None:
    pass
