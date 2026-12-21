"""Retain every saved reconciliation version and close document truncation gaps."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
revision='feo1_accounts_setup_documents'
down_revision='fen1_transaction_dates'
branch_labels=None
depends_on=None

def upgrade():
    op.create_table('account_reconciliation_document',
        sa.Column('id',postgresql.UUID(as_uuid=True),primary_key=True),
        sa.Column('source_kind',sa.String(16),nullable=False),
        sa.Column('source_id',postgresql.UUID(as_uuid=True),nullable=False),
        sa.Column('bank_id',postgresql.UUID(as_uuid=True)),
        sa.Column('bank_name',sa.String(300),nullable=False),
        sa.Column('period_end_date',sa.Date(),nullable=False),
        sa.Column('status',sa.String(32),nullable=False),
        sa.Column('record_json',sa.Text(),nullable=False),
        sa.Column('sha256',sa.String(64),nullable=False),
        sa.Column('created_at',sa.DateTime(timezone=True),nullable=False))
    op.create_index('ix_account_reconciliation_document_source_id','account_reconciliation_document',['source_id'])
    op.execute("""CREATE FUNCTION retain_account_reconciliation() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE body text; bank uuid; label text; kind text;
    BEGIN
      IF TG_OP='UPDATE' AND to_jsonb(OLD)=to_jsonb(NEW) THEN RETURN NEW; END IF;
      body:=to_jsonb(NEW)::text;
      bank:=(to_jsonb(NEW)->>'firm_bank_account_id')::uuid;
      kind:=CASE WHEN bank IS NULL THEN 'firm' ELSE 'bank' END;
      SELECT name INTO label FROM firm_bank_account WHERE id=bank;
      INSERT INTO account_reconciliation_document(id,source_kind,source_id,bank_id,bank_name,period_end_date,status,record_json,sha256,created_at)
      VALUES(gen_random_uuid(),kind,NEW.id,bank,coalesce(label,'All client bank accounts'),NEW.period_end_date,NEW.status::text,body,encode(sha256(convert_to(body,'UTF8')),'hex'),clock_timestamp());
      RETURN NEW;
    END $$""")
    for table in ('bank_reconciliation','client_account_reconciliation'):
        # Retain current legacy/draft records without changing or reapproving them.
        kind='bank' if table=='bank_reconciliation' else 'firm'
        bank='r.firm_bank_account_id' if kind=='bank' else 'NULL::uuid'
        label="coalesce((SELECT name FROM firm_bank_account WHERE id=r.firm_bank_account_id),'Bank account')" if kind=='bank' else "'All client bank accounts'"
        op.execute(f"""INSERT INTO account_reconciliation_document SELECT gen_random_uuid(),'{kind}',r.id,{bank},{label},r.period_end_date,r.status::text,to_jsonb(r)::text,encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex'),clock_timestamp() FROM {table} r""")
        op.execute(f'CREATE TRIGGER retain_account_reconciliation AFTER INSERT OR UPDATE ON {table} FOR EACH ROW EXECUTE FUNCTION retain_account_reconciliation()')
    op.execute("""CREATE FUNCTION protect_account_document() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Retained accounting documents are immutable; append a new version'; END $$""")
    op.execute('CREATE TRIGGER immutable_account_document BEFORE UPDATE OR DELETE ON account_reconciliation_document FOR EACH ROW EXECUTE FUNCTION protect_account_document()')
    for table in ('account_reconciliation_document','bank_statement_evidence','bank_opening_balance'):
        op.execute(f'CREATE TRIGGER immutable_account_document_truncate BEFORE TRUNCATE ON {table} FOR EACH STATEMENT EXECUTE FUNCTION protect_account_document()')

def downgrade():
    raise RuntimeError('Retained document versions must not be discarded; roll forward instead.')
