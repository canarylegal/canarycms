"""Shared UTC recognition rules for financial reports and reconciliations."""
from datetime import date, datetime, time, timedelta, timezone

from sqlalchemy import func, or_, select
from app.models import LedgerEntry


def ledger_effective_at():
    # Legacy rows without approval evidence retain their recorded posting date.
    return func.coalesce(LedgerEntry.transaction_at, LedgerEntry.recognised_at, LedgerEntry.posted_at)


def entry_effective_at(entry):
    return entry.transaction_at or entry.recognised_at or entry.posted_at


def accounting_cutoff(as_of: date):
    return datetime.combine(as_of + timedelta(days=1), time.min, tzinfo=timezone.utc)


def external_client_movement():
    """Exclude linked internal allocations, including their compensating journals."""
    from app.models import InterMatterJournal
    return ~select(InterMatterJournal.id).where(or_(
        InterMatterJournal.from_pair_id == LedgerEntry.pair_id,
        InterMatterJournal.to_pair_id == LedgerEntry.pair_id,
    )).exists()
