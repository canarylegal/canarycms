"""Cashbook is a read-only view of the same bank evidence used in reconciliation."""
from datetime import date, datetime, timezone
import uuid
import pytest
from fastapi import HTTPException
from sqlalchemy import select
from tests import test_three_way as s
from app.cashbook_service import cashbook
from app.models import LedgerEntry, FirmBankAccount, UserPermissionCategory, UserRole
from tests.ledger_test_helpers import add_user


def book(db,user,bank,**kwargs):
    return cashbook(db,user,bank_id=bank.id,date_to=s.AT,**kwargs)['banks'][0]


def test_cashbook_agrees_with_reconciliation_without_statement_input():
    db,user,_,bank,_,_,line,leg=s.setup();s.match(db,user,line,leg)
    b=book(db,user,bank);r=s.report(db,user,bank)
    assert b['verified'] and not b['issues']
    assert b['closing_balance_pence']==r['cashbook_balance_pence']==10000
    assert b['entries'][0]['matching_status']=='matched'
    assert b['entries'][0]['running_balance_pence']==10000


def test_cashbook_date_filter_preserves_opening_running_and_current_balances():
    db,user,_,bank,account,_,_,_=s.setup()
    leg=s.new_leg(db,account,bank,user,-2000,datetime(2026,1,20,tzinfo=timezone.utc));s.evidence(leg)
    later=s.new_leg(db,account,bank,user,5000,datetime(2026,2,1,tzinfo=timezone.utc));s.evidence(later);db.flush()
    b=book(db,user,bank,date_from=date(2026,1,19))
    assert b['opening_balance_pence']==10000 and b['closing_balance_pence']==8000
    assert b['current_balance_pence']==13000
    assert len(b['entries'])==1 and b['entries'][0]['running_balance_pence']==8000


def test_cashbook_does_not_infer_missing_classification_or_openings():
    db,user,_,bank,_,_,_,_=s.fixture()
    b=book(db,user,bank)
    assert not b['verified'] and b['entries']==[]
    assert any('Incomplete' in i for i in b['issues'])
    assert any('opening' in i for i in b['issues'])


def test_cashbook_bank_separation_and_pending_exclusion():
    db,user,_,bank,account,_,_,_=s.setup()
    other=FirmBankAccount(name='Second bank',account_kind='client',is_active=True);db.add(other);db.flush();s.opening(db,user,other)
    leg=s.new_leg(db,account,other,user,3000,s.JAN);s.evidence(leg)
    pending=s.new_leg(db,account,bank,user,9000,s.JAN);pending.is_approved=False;pending.is_anticipated=True;db.flush()
    rows={b['bank_id']:b for b in cashbook(db,user,date_to=s.AT)['banks']}
    assert rows[str(bank.id)]['closing_balance_pence']==10000
    assert rows[str(other.id)]['closing_balance_pence']==3000


def test_cashbook_does_not_change_postings_and_shows_future_match_separately():
    db,user,_,bank,_,_,line,leg=s.setup();line.statement_date=date(2026,2,1);db.flush();s.match(db,user,line,leg)
    before=[(e.id,e.posted_at,e.recognised_at,e.bank_evidence_at) for e in db.scalars(select(LedgerEntry))]
    b=book(db,user,bank)
    assert b['entries'][0]['matching_status']=='matched_later'
    assert before==[(e.id,e.posted_at,e.recognised_at,e.bank_evidence_at) for e in db.scalars(select(LedgerEntry))]
    assert not db.new and not db.dirty


def test_cashbook_permission_does_not_grant_reports_posting_or_approval():
    db,user,_,bank,_,_,_,_=s.setup()
    report_category=UserPermissionCategory(name='Report reader '+str(uuid.uuid4()),perm_reports=True,perm_fee_earner=True,perm_admin=False)
    cashier_category=UserPermissionCategory(name='Cashier '+str(uuid.uuid4()),perm_reports=False,perm_approve_payments=True,perm_admin=False)
    db.add_all([report_category,cashier_category]);db.flush()
    reader=add_user(db,role=UserRole.user,permission_category_id=report_category.id)
    cashier=add_user(db,role=UserRole.user,permission_category_id=cashier_category.id)
    with pytest.raises(HTTPException) as e:book(db,reader,bank)
    assert e.value.status_code==403
    assert book(db,cashier,bank)['closing_balance_pence']==10000
    with pytest.raises(HTTPException,match='permission to run reports'):s.report(db,cashier,bank)
    from app.permission_checks import user_may_post_client, user_may_approve_reconciliations
    assert not user_may_post_client(reader,db) and not user_may_approve_reconciliations(reader,db)


def test_cashbook_rejects_future_or_reversed_periods():
    db,user,_,bank,_,_,_,_=s.setup()
    with pytest.raises(HTTPException):book(db,user,bank,date_from=date(2026,2,1))
    with pytest.raises(HTTPException):cashbook(db,user,date_to=date(2999,1,1))


def test_cashbook_internal_transfers_do_not_create_bank_movements():
    from tests.ledger_test_helpers import add_case
    from app.inter_matter_journal_service import create_inter_matter_journal
    from app.schemas.bank import InterMatterJournalCreate
    db,user,matter,bank,_,_,_,_=s.setup();bank.is_active=True
    other=add_case(db,fee_earner_user_id=user.id)
    create_inter_matter_journal(db,payload=InterMatterJournalCreate(from_case_id=matter.id,to_case_id=other.id,
        amount_pence=2000,description='Allocation only',firm_bank_account_id=bank.id),user=user)
    b=cashbook(db,user,bank_id=bank.id)['banks'][0]
    assert b['current_balance_pence']==10000 and len(b['entries'])==1 and not b['issues']


def test_cashbook_office_transfer_and_reversal_remain_visible_and_balance():
    from app.ledger_service import post_transaction
    from app.ledger_operations import reverse_posting
    from app.schemas.ledger import LedgerPostCreate,LedgerReversalCreate
    db,user,matter,bank,_,_,_,_=s.setup();bank.is_active=True
    transfer=post_transaction(matter.id,LedgerPostCreate(description='Transfer to office',amount_pence=2000,
        client_direction='debit',office_direction='credit',firm_bank_account_id=bank.id,payment_method='bacs',contact_label='N/A'),user,db)
    assert cashbook(db,user,bank_id=bank.id)['banks'][0]['current_balance_pence']==8000
    reverse_posting(db,case_id=matter.id,pair_id=transfer.pair_id,payload=LedgerReversalCreate(idempotency_key=uuid.uuid4(),reason='Cancelled'),user=user)
    b=cashbook(db,user,bank_id=bank.id)['banks'][0]
    assert b['current_balance_pence']==10000 and len(b['entries'])==3
    assert any(e['matching_status']=='correction' for e in b['entries']) and not b['issues']


def test_cashbook_migrated_opening_does_not_infer_or_double_count_legacy_rows():
    db,user,_,bank,_,_,line,leg=s.fixture()
    leg.posted_at=datetime(2025,12,20,tzinfo=timezone.utc);line.statement_date=date(2026,1,5);db.commit()
    s.opening(db,user,bank,cash=10000,statement=0,outstanding={leg.pair_id:'Cheque lodged before migration'})
    b=book(db,user,bank)
    assert b['opening_balance_pence']==b['closing_balance_pence']==b['current_balance_pence']==10000
    assert b['entries']==[] and not b['issues'] and leg.accounting_classification is None



def test_cashbook_same_day_running_balances_follow_audit_order_not_random_ids():
    from app.models import LedgerDirection
    from app.bank_posting_evidence import capture_bank_evidence
    db,user,_,_,account,_,_,_=s.setup()
    bank=FirmBankAccount(name='Same-day ordering',account_kind='client',is_active=True);db.add(bank);db.flush();s.opening(db,user,bank)
    for pair,amount,hour in [(uuid.UUID(int=2),12500,10),(uuid.UUID(int=1),-2500,11)]:
        entered=datetime(2026,1,20,hour,tzinfo=timezone.utc)
        leg=LedgerEntry(account_id=account.id,pair_id=pair,firm_bank_account_id=bank.id,
            direction=LedgerDirection.credit if amount>0 else LedgerDirection.debit,amount_pence=abs(amount),
            description='Same-day movement',is_approved=True,is_anticipated=False,posted_by_user_id=user.id,
            posted_at=entered,recognised_at=entered,transaction_at=s.JAN,accounting_classification='external')
        capture_bank_evidence(leg,entered);db.add(leg)
    db.flush()
    b=book(db,user,bank)
    assert [e['amount_pence'] for e in b['entries']]==[12500,-2500]
    assert [e['running_balance_pence'] for e in b['entries']]==[12500,10000]
    assert b['current_balance_pence']==b['closing_balance_pence']==10000
    assert {e['date'] for e in b['entries']}=={'2026-01-15'}
