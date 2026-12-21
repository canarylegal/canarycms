"""Retain approved invoice originals independently of editable matter files."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
revision='fep1_invoice_documents'
down_revision='feo1_accounts_setup_documents'
branch_labels=None
depends_on=None


def upgrade():
    op.create_table('account_invoice_document',
        sa.Column('id',postgresql.UUID(as_uuid=True),primary_key=True),
        sa.Column('invoice_id',postgresql.UUID(as_uuid=True),nullable=False,unique=True),
        sa.Column('case_id',postgresql.UUID(as_uuid=True),nullable=False),
        sa.Column('invoice_number',sa.String(200),nullable=False),
        sa.Column('filename',sa.String(500),nullable=False),
        sa.Column('source_file_id',postgresql.UUID(as_uuid=True)),
        sa.Column('source_version',sa.Integer()),
        sa.Column('provenance',sa.String(40),nullable=False),
        sa.Column('content',sa.LargeBinary(),nullable=False),
        sa.Column('sha256',sa.String(64),nullable=False),
        sa.Column('approved_at',sa.DateTime(timezone=True),nullable=False),
        sa.Column('retained_at',sa.DateTime(timezone=True),nullable=False))
    op.create_index('ix_account_invoice_document_case_id','account_invoice_document',['case_id'])
    op.execute('CREATE TRIGGER immutable_invoice_document BEFORE UPDATE OR DELETE ON account_invoice_document FOR EACH ROW EXECUTE FUNCTION protect_account_document()')
    op.execute('CREATE TRIGGER immutable_invoice_document_truncate BEFORE TRUNCATE ON account_invoice_document FOR EACH STATEMENT EXECUTE FUNCTION protect_account_document()')


def downgrade():
    raise RuntimeError('Retained invoice originals must not be discarded; roll forward instead.')
