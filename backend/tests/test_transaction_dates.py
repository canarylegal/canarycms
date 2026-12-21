"""Late accounting dates must not rewrite audit time or bypass financial controls."""
import uuid
from datetime import date, datetime, timezone

import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app.ledger_service import post_transaction, approve_ledger_pair, update_ledger_pair_unapproved, get_ledger
from app.ledger_operations import reverse_posting
from app.ledger_audit import ledger_post_meta
from app.models import LedgerEntry, BankReconciliation
from app.schemas.ledger import LedgerPostCreate, LedgerPairUpdate, LedgerReversalCreate
from app.reporting_cutoffs import entry_effective_at
from tests import test_three_way as scenario

ENTERED = datetime(2026, 2, 5, 14, 30, tzinfo=timezone.utc)
DAY = date(2026, 1, 31)


def dated_setup(monkeypatch):
    values = scenario.setup()
    values[3].is_active = True
    values[0].flush()
    monkeypatch.setattr('app.ledger_service.utcnow', lambda: ENTERED)
    return values


def payload(bank, **changes):
    return LedgerPostCreate(**dict(dict(description='Late January receipt', amount_pence=5000,
        client_direction='credit', firm_bank_account_id=bank.id, payment_method='bacs',
        contact_label='N/A', transaction_date=DAY), **changes))


def legs(db, result):
    return list(db.scalars(select(LedgerEntry).where(LedgerEntry.pair_id == result.pair_id)))


def test_late_receipt_reconciles_transaction_month_and_preserves_audit(monkeypatch):
    db,user,matter,bank,_,imp,line,original=dated_setup(monkeypatch)
    scenario.match(db,user,line,original)
    p=payload(bank)
    result=post_transaction(matter.id,p,user,db)
    leg=legs(db,result)[0]
    assert leg.posted_at.replace(tzinfo=timezone.utc)==ENTERED
    assert leg.recognised_at.replace(tzinfo=timezone.utc)==ENTERED
    assert leg.transaction_at.date()==DAY and leg.bank_evidence_at.date()==DAY
    statement=scenario.new_line(db,imp,5000);statement.statement_date=DAY;db.flush()
    scenario.match(db,user,statement,leg)
    report=scenario.report(db,user,bank,balance=15000)
    assert report['issues']==[]
    assert report['cashbook_balance_pence']==report['client_ledger_total_pence']==15000
    assert report['bank_to_cashbook_difference_pence']==report['cashbook_to_ledger_difference_pence']==0
    earlier=scenario.report(db,user,bank,balance=10000,at=date(2026,1,30))
    assert earlier['cashbook_balance_pence']==earlier['client_ledger_total_pence']==10000
    output=next(e for e in get_ledger(matter.id,db).entries if e.id==leg.id)
    assert output.transaction_date==DAY and output.recognised_at.replace(tzinfo=timezone.utc)==ENTERED
    assert ledger_post_meta(matter.id,result.pair_id,p,db,is_approved=True)['transaction_date']=='2026-01-31'


def test_exact_matching_uses_transaction_date_not_entry_date(monkeypatch):
    from app.bank_matching_service import suggested_matches
    db,user,matter,bank,_,imp,_,_=dated_setup(monkeypatch)
    result=post_transaction(matter.id,payload(bank),user,db)
    statement=scenario.new_line(db,imp,5000);statement.statement_date=DAY;db.flush()
    suggestions=suggested_matches(db,line_id=statement.id,actor=user)
    assert str(result.pair_id) in str(suggestions)
    assert 'Dates 0 day(s) apart' in suggestions['candidates'][0]['reasons']
    assert statement.matched_pair_id is None


@pytest.mark.parametrize('which',['bank','firm'])
def test_backdating_checks_closed_accounting_period(monkeypatch,which):
    db,user,matter,bank,_,_,_,_=dated_setup(monkeypatch)
    if which=='bank':
        db.add(BankReconciliation(firm_bank_account_id=bank.id,period_end_date=DAY,
            statement_balance_pence=0,status='approved',prepared_by_user_id=user.id))
    else:
        from app.models import ClientAccountReconciliation, ReconciliationStatus
        db.add(ClientAccountReconciliation(period_end_date=DAY,status=ReconciliationStatus.approved,
            bank_statement_balance_pence=0,ledger_client_total_pence=10000,ledger_office_total_pence=0,difference_pence=-10000,prepared_by_user_id=user.id))
    db.flush()
    with pytest.raises(HTTPException,match='approved'):
        post_transaction(matter.id,payload(bank),user,db)
    assert len(list(db.scalars(select(LedgerEntry))))==1


def test_backdating_cannot_change_verified_opening(monkeypatch):
    db,user,matter,bank,_,_,_,_=dated_setup(monkeypatch)
    with pytest.raises(HTTPException,match='verified opening'):
        post_transaction(matter.id,payload(bank,transaction_date=scenario.BEFORE),user,db)


def test_future_transaction_date_is_rejected(monkeypatch):
    from datetime import timedelta
    from app.accounting_dates import accounting_today
    db,user,matter,bank,_,_,_,_=dated_setup(monkeypatch)
    with pytest.raises(HTTPException,match='future'):
        post_transaction(matter.id,payload(bank,transaction_date=accounting_today()+timedelta(days=1)),user,db)


@pytest.mark.parametrize('day',[date(2026,1,14),date(2026,1,16)])
def test_backdated_debit_cannot_spend_future_receipt_or_cause_later_deficit(monkeypatch,day):
    db,user,matter,bank,account,_,_,_=dated_setup(monkeypatch)
    if day.day==16:
        payment=scenario.new_leg(db,account,bank,user,-9000,datetime(2026,1,20,tzinfo=timezone.utc));scenario.evidence(payment)
        receipt=scenario.new_leg(db,account,bank,user,10000,datetime(2026,2,1,tzinfo=timezone.utc));scenario.evidence(receipt)
        db.flush()
    with pytest.raises(HTTPException,match='deficit'):
        post_transaction(matter.id,payload(bank,client_direction='debit',transaction_date=day),user,db)


def test_backdated_debit_checks_bank_allocation_separately(monkeypatch):
    db,user,matter,bank,account,_,_,_=dated_setup(monkeypatch)
    from app.models import FirmBankAccount
    other=FirmBankAccount(name='Other client bank',account_kind='client',is_active=True)
    db.add(other);db.flush()
    scenario.opening(db,user,other)
    late=scenario.new_leg(db,account,other,user,8000,datetime(2026,2,1,tzinfo=timezone.utc));scenario.evidence(late);db.flush()
    with pytest.raises(HTTPException,match='for this bank'):
        post_transaction(matter.id,payload(other,client_direction='debit'),user,db)


def test_client_office_legs_share_date_and_reversal_keeps_correction_date(monkeypatch):
    db,user,matter,bank,_,_,_,_=dated_setup(monkeypatch)
    result=post_transaction(matter.id,payload(bank,client_direction='debit',office_direction='credit'),user,db)
    assert len(legs(db,result))==2
    assert all(e.transaction_at.date()==DAY and e.posted_at.replace(tzinfo=timezone.utc)==ENTERED for e in legs(db,result))
    monkeypatch.setattr('app.ledger_operations.utcnow',lambda:ENTERED)
    reverse_posting(db,case_id=matter.id,pair_id=result.pair_id,payload=LedgerReversalCreate(idempotency_key=uuid.uuid4(),reason='Correct wrong payment'),user=user)
    compensating=list(db.scalars(select(LedgerEntry).where(LedgerEntry.pair_id!=result.pair_id,LedgerEntry.description.like('Reversal%'))))
    assert compensating and all(entry_effective_at(e).date()==ENTERED.date() for e in compensating)
    assert scenario.report(db,user,bank,balance=5000)['client_ledger_total_pence']==5000


def test_pending_date_amendment_approval_rechecks_locks_and_keeps_audit(monkeypatch):
    db,user,matter,bank,_,_,_,_=dated_setup(monkeypatch)
    result=post_transaction(matter.id,payload(bank,anticipated=True,anticipated_for_date=date(2026,2,10),transaction_date=None),user,db)
    assert scenario.report(db,user,bank)['client_ledger_total_pence']==10000
    update_ledger_pair_unapproved(matter.id,result.pair_id,LedgerPairUpdate(transaction_date=DAY),user,db)
    closed=BankReconciliation(firm_bank_account_id=bank.id,period_end_date=DAY,statement_balance_pence=0,status='approved',prepared_by_user_id=user.id)
    db.add(closed);db.flush()
    with pytest.raises(HTTPException,match='approved'):
        approve_ledger_pair(matter.id,result.pair_id,user,db)
    assert all(not e.is_approved for e in legs(db,result))
    closed.status='draft';db.flush()
    approve_ledger_pair(matter.id,result.pair_id,user,db)
    assert all(e.is_approved and e.transaction_at.date()==DAY and e.recognised_at.replace(tzinfo=timezone.utc)==ENTERED for e in legs(db,result))
    with pytest.raises(HTTPException,match='cannot be edited'):
        update_ledger_pair_unapproved(matter.id,result.pair_id,LedgerPairUpdate(transaction_date=date(2026,1,30)),user,db)


def test_anticipated_due_date_is_never_an_accounting_date(monkeypatch):
    db,user,matter,bank,_,_,_,_=dated_setup(monkeypatch)
    result=post_transaction(matter.id,payload(bank,anticipated=True,anticipated_for_date=DAY,transaction_date=None),user,db)
    approve_ledger_pair(matter.id,result.pair_id,user,db)
    leg=legs(db,result)[0]
    assert leg.transaction_at is None and entry_effective_at(leg).date()==ENTERED.date()
    assert scenario.report(db,user,bank)['client_ledger_total_pence']==10000


def test_undated_legacy_records_retain_original_cutoff(monkeypatch):
    db,user,_,bank,_,_,_,old=dated_setup(monkeypatch)
    assert old.transaction_at is None
    assert entry_effective_at(old).date()==scenario.JAN.date()
    assert scenario.report(db,user,bank)['client_ledger_total_pence']==10000


def test_ledger_export_separates_transaction_and_audit_dates(monkeypatch):
    from app.ledger_export import build_case_ledger_workbook
    db,user,matter,bank,_,_,_,_=dated_setup(monkeypatch)
    post_transaction(matter.id,payload(bank),user,db)
    workbook=build_case_ledger_workbook(matter,get_ledger(matter.id,db))
    rows=list(workbook.active.values)
    row=next(r for r in rows if len(r)>2 and r[2]=='Late January receipt')
    assert row[0]=='2026-01-31'
    assert row[-2].startswith('2026-02-05T14:30') and row[-1].startswith('2026-02-05T14:30')


def test_date_is_part_of_retry_identity_and_null_preserves_old_requests():
    from app.ledger_integrity import request_receipt
    p=LedgerPostCreate(description='Receipt',amount_pence=1000,client_direction='credit')
    context=uuid.uuid4()
    original=request_receipt(None,None,'posting',p,context)[0]
    assert request_receipt(None,None,'posting',p.model_copy(update={'transaction_date':None}),context)[0]==original
    assert request_receipt(None,None,'posting',p.model_copy(update={'transaction_date':DAY}),context)[0]!=original


def test_xero_export_uses_accounting_date_for_period_and_csv(monkeypatch):
    from app.xero_export_service import build_xero_journal_csv
    from app.models import XeroIntegrationSettings
    db,user,matter,bank,_,_,_,_=dated_setup(monkeypatch)
    post_transaction(matter.id,payload(bank,client_direction='debit',office_direction='credit'),user,db)
    data,count=build_xero_journal_csv(db,period_from=date(2026,1,1),period_to=DAY,settings=XeroIntegrationSettings())
    assert count==1 and b'2026-01-31' in data and b'2026-02-05' not in data


def test_date_only_posting_does_not_sort_before_existing_same_day_receipt(monkeypatch):
    from app.ledger_export import build_case_ledger_workbook
    db,user,matter,bank,_,_,_,old=dated_setup(monkeypatch)
    result=post_transaction(matter.id,payload(bank,client_direction='debit',transaction_date=scenario.JAN.date()),user,db)
    ledger=get_ledger(matter.id,db)
    assert ledger.entries[0].id==old.id and ledger.entries[1].pair_id==result.pair_id
    rows=list(build_case_ledger_workbook(matter,ledger).active.values)
    payment=next(r for r in rows if len(r)>2 and r[2]=='Late January receipt')
    assert payment[9]==50.0


def test_pending_approval_rechecks_historical_funds(monkeypatch):
    db,user,matter,bank,_,_,_,_=dated_setup(monkeypatch)
    result=post_transaction(matter.id,payload(bank,anticipated=True,anticipated_for_date=DAY,
        client_direction='debit',transaction_date=date(2026,1,14)),user,db)
    with pytest.raises(HTTPException,match='deficit'):
        approve_ledger_pair(matter.id,result.pair_id,user,db)
    assert all(not e.is_approved and e.recognised_at is None for e in legs(db,result))


def test_public_posting_payload_cannot_overwrite_audit_timestamps():
    from pydantic import ValidationError
    for field in ('posted_at','recognised_at','transaction_at'):
        with pytest.raises(ValidationError,match='Extra inputs'):
            LedgerPostCreate(description='Receipt',amount_pence=1000,client_direction='credit',**{field:ENTERED})
