"""Separate accounting dates from immutable entry and approval timestamps.

Existing dates are deliberately not inferred or backfilled.
"""
from alembic import op
import sqlalchemy as sa

revision = 'fen1_transaction_dates'
down_revision = 'fem1_reconciliation_controls'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('ledger_entry', sa.Column('transaction_at', sa.DateTime(timezone=True), nullable=True))
    op.execute("""CREATE FUNCTION protect_ledger_transaction_date() RETURNS trigger AS $$
    BEGIN
      IF (OLD.transaction_at IS NOT NULL AND OLD.posted_at IS DISTINCT FROM NEW.posted_at) OR
         (OLD.is_approved AND (OLD.transaction_at IS DISTINCT FROM NEW.transaction_at OR
             (OLD.transaction_at IS NOT NULL AND OLD.recognised_at IS DISTINCT FROM NEW.recognised_at))) THEN
        RAISE EXCEPTION 'Recorded timestamps and approved transaction dates are immutable; use a compensating posting';
      END IF;
      RETURN NEW;
    END; $$ LANGUAGE plpgsql""")
    op.execute("""CREATE TRIGGER ledger_transaction_date_immutable BEFORE UPDATE ON ledger_entry
        FOR EACH ROW EXECUTE FUNCTION protect_ledger_transaction_date()""")


def downgrade():
    raise RuntimeError('Transaction dates and audit history must be retained; roll forward instead.')
