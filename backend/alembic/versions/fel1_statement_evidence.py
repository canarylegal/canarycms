"""Retain immutable bank statement source files; leave existing approvals intact."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = 'fel1_statement_evidence'
down_revision = 'fek1_three_way'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('bank_statement_evidence',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('firm_bank_account_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('firm_bank_account.id'), nullable=False),
        sa.Column('filename', sa.String(300), nullable=False),
        sa.Column('content_type', sa.String(100), nullable=False),
        sa.Column('content', sa.LargeBinary(), nullable=False),
        sa.Column('sha256', sa.String(64), nullable=False),
        sa.Column('size_bytes', sa.Integer(), nullable=False),
        sa.Column('uploaded_by_user_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('user.id'), nullable=False),
        sa.Column('uploaded_at', sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint('firm_bank_account_id', 'sha256', name='uq_bank_evidence_hash'))
    op.execute("""CREATE FUNCTION protect_bank_statement_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Bank statement evidence is append-only'; END $$""")
    op.execute('CREATE TRIGGER bank_statement_evidence_immutable BEFORE UPDATE OR DELETE ON bank_statement_evidence FOR EACH ROW EXECUTE FUNCTION protect_bank_statement_evidence()')


def downgrade():
    op.drop_table('bank_statement_evidence')
    op.execute('DROP FUNCTION protect_bank_statement_evidence()')
