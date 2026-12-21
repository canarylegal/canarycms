"""Opening controls shared by operational entry points; history remains readable."""
from fastapi import HTTPException
from sqlalchemy import select
from app.models import BankOpeningBalance, FirmBankAccount
from app.accounting_dates import accounting_today
from app.accounting_periods import lock_periods


def verified_opening(db, bank_id=None):
    query = select(BankOpeningBalance).join(FirmBankAccount, FirmBankAccount.id == BankOpeningBalance.firm_bank_account_id).where(FirmBankAccount.account_kind == 'client')
    if bank_id is not None:
        query = query.where(BankOpeningBalance.firm_bank_account_id == bank_id)
    rows = db.scalars(query.order_by(BankOpeningBalance.verified_at.desc(), BankOpeningBalance.id)).all()
    latest = {}
    for row in rows:
        latest.setdefault(row.firm_bank_account_id, row)
    return next((row for row in latest.values() if row.as_of <= accounting_today()), None)


def require_accounts_ready(db, bank_id=None):
    # Serialize with opening verification. No historical report or inactive bank is
    # evidence of a verified opening. This gate never writes an inferred opening.
    lock_periods(db)
    if verified_opening(db) is None:
        raise HTTPException(409, 'Verify at least one client opening in Accounts → Bank accounts → Opening balances before new accounting activity, including office postings and invoice approval. Continue only opens the workspace; existing records and controlled opening migration remain available.')
    if bank_id is not None and verified_opening(db, bank_id) is None:
        raise HTTPException(409, 'Verify the opening reconciliation for this client bank in Accounts → Bank accounts → Opening balances before using it.')
