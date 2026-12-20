"""Explicit accounting dates, with immutable audit times and historical safeguards."""
from collections import defaultdict
from datetime import datetime, time, timezone

from fastapi import HTTPException
from sqlalchemy import select

from app.accounting_dates import accounting_today
from app.models import BankOpeningBalance, LedgerEntry
from app.reporting_cutoffs import entry_effective_at
from app.ledger_integrity import require_posting_period


def transaction_at(day):
    if day is None:
        return None
    if day > accounting_today():
        raise HTTPException(422, 'Transaction date cannot be in the future. Use an anticipated payment for money not yet received or paid.')
    return datetime.combine(day, time.min, tzinfo=timezone.utc)


def require_transaction_period(db, bank_ids, at):
    if at is None:
        return
    transaction_at(at.date())  # Revalidate when a pending posting is approved.
    require_posting_period(db, bank_ids, at=at)
    # A verified opening already incorporates every transaction through its date.
    # Adding another would silently invalidate that independently verified baseline.
    if bank_ids and db.scalar(select(BankOpeningBalance.id).where(
        BankOpeningBalance.firm_bank_account_id.in_([b for b in bank_ids if b]),
        BankOpeningBalance.as_of >= at.date()).limit(1)):
        raise HTTPException(409, 'Transaction date is on or before a verified opening balance. Review the opening evidence and use the controlled correction procedure.')


def require_historical_funds(db, account_id, bank_id, amount, at):
    """Reject a backdated debit that creates a daily deficit at either scope.

    The account writer lock is held by the posting/approval service. Date-only
    postings have no asserted intraday sequence, so compare daily closing balances.
    Existing current-balance guards still run separately.
    """
    if at is None:
        return
    rows = list(db.scalars(select(LedgerEntry).where(
        LedgerEntry.account_id == account_id, LedgerEntry.is_approved.is_(True),
        LedgerEntry.is_anticipated.is_(False))))
    for bank_only in (False, True):
        daily = defaultdict(int)
        for entry in rows:
            if bank_only and entry.firm_bank_account_id != bank_id:
                continue
            daily[entry_effective_at(entry).date()] += (entry.amount_pence if entry.direction == 'credit' else -entry.amount_pence)
        day = at.date()
        daily[day] -= amount
        balance = 0
        for current_day in sorted(daily):
            balance += daily[current_day]
            if current_day >= day and balance < 0:
                scope = 'for this bank' if bank_only else 'across all banks'
                raise HTTPException(422, f'This transaction would put the client account into deficit {scope} on {current_day.isoformat()}. Later receipts cannot fund an earlier payment.')
