"""Posting bank evidence and versioned reconciliation evidence; no legacy inference."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
revision = 'fek1_three_way'
down_revision = 'fej1_statement_import_hash'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("bank_statement_line", sa.Column("duplicate_of_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("bank_statement_line.id")))
    op.add_column('ledger_entry', sa.Column('accounting_classification', sa.String(24)))
    op.add_column('ledger_entry', sa.Column('bank_evidence_account_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('firm_bank_account.id')))
    op.add_column('ledger_entry', sa.Column('bank_evidence_amount_pence', sa.BigInteger()))
    op.add_column('ledger_entry', sa.Column('bank_evidence_at', sa.DateTime(timezone=True)))
    op.add_column('bank_reconciliation', sa.Column('three_way_json', sa.Text()))
    op.create_table('bank_opening_balance',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('firm_bank_account_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('firm_bank_account.id'), nullable=False),
        sa.Column('as_of', sa.Date(), nullable=False),
        sa.Column('cashbook_balance_pence', sa.BigInteger(), nullable=False),
        sa.Column('statement_balance_pence', sa.BigInteger(), nullable=False),
        sa.Column('evidence_json', sa.Text(), nullable=False),
        sa.Column('verified_by_user_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('user.id'), nullable=False),
        sa.Column('verified_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('previous_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('bank_opening_balance.id')))
    op.execute("""CREATE FUNCTION protect_posting_bank_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF OLD.is_approved AND OLD.bank_evidence_at IS NOT NULL AND
            (NEW.accounting_classification, NEW.bank_evidence_account_id, NEW.bank_evidence_amount_pence, NEW.bank_evidence_at)
            IS DISTINCT FROM (OLD.accounting_classification, OLD.bank_evidence_account_id, OLD.bank_evidence_amount_pence, OLD.bank_evidence_at)
          THEN RAISE EXCEPTION 'Approved bank evidence requires a compensating posting'; END IF;
          RETURN NEW;
        END $$""")
    op.execute('CREATE TRIGGER posting_bank_evidence_immutable BEFORE UPDATE ON ledger_entry FOR EACH ROW EXECUTE FUNCTION protect_posting_bank_evidence()')
    op.execute("""CREATE FUNCTION protect_bank_opening() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'Verified opening evidence is append-only'; END $$""")
    op.execute('CREATE TRIGGER bank_opening_immutable BEFORE UPDATE OR DELETE ON bank_opening_balance FOR EACH ROW EXECUTE FUNCTION protect_bank_opening()')


def downgrade():
    op.drop_column("bank_statement_line", "duplicate_of_id")
    op.execute('DROP TRIGGER posting_bank_evidence_immutable ON ledger_entry')
    op.execute('DROP FUNCTION protect_posting_bank_evidence()')
    op.drop_table('bank_opening_balance')
    op.execute('DROP FUNCTION protect_bank_opening()')
    op.drop_column('bank_reconciliation', 'three_way_json')
    for name in ('bank_evidence_at', 'bank_evidence_amount_pence', 'bank_evidence_account_id', 'accounting_classification'):
        op.drop_column('ledger_entry', name)
