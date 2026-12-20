"""Explicit reconciliation sign-off and resumable preparation; retain all approvals."""
from alembic import op
import sqlalchemy as sa
revision = 'fem1_reconciliation_controls'
down_revision = 'fel1_statement_evidence'
branch_labels = None
depends_on = None

def upgrade():
    op.add_column('user_permission_category', sa.Column('perm_approve_reconciliations', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column('bank_reconciliation', sa.Column('preparation_json', sa.Text(), nullable=True))

def downgrade():
    if op.get_bind().execute(sa.text('SELECT count(*) FROM bank_reconciliation WHERE preparation_json IS NOT NULL')).scalar():
        raise RuntimeError('Complete saved reconciliation preparations before downgrading; draft work must not be lost')
    op.drop_column('bank_reconciliation', 'preparation_json')
    op.drop_column('user_permission_category', 'perm_approve_reconciliations')
