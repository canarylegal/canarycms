import json
from datetime import timedelta
import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select
from app import cashbook_warnings as warnings
from app.cashbook_service import cashbook
from app.models import AuditEvent, FirmBankAccount, UserPermissionCategory, UserRole
from app.audit_display import format_audit_summary
from app.routers.admin_audit import ACCOUNTS_AUDIT_ACTIONS
from tests import test_three_way as s
from tests.ledger_test_helpers import add_user


def payload(book, **kw):
    return warnings.DismissCashbookWarning(bank_id=book['bank_id'], warning_key=book['warning_key'], reason='Reviewed the migration evidence; balance remains unverified', **kw)


def test_all_bank_checks_include_provisional_findings_without_cashbook_navigation():
    db,user,_,bank,_,_,_,_=s.fixture()
    other=FirmBankAccount(name='Other unverified bank',account_kind='client',is_active=True);db.add(other);db.flush()
    books=cashbook(db,user)['banks']
    assert {b['bank_id'] for b in books}=={str(bank.id),str(other.id)}
    assert all(b['issues'] and b['warning_key'] and not b['warning_dismissed'] for b in books)


def test_dismissal_persists_is_audited_idempotent_and_never_verifies_balance():
    db,user,_,bank,_,_,_,_=s.fixture()
    before=cashbook(db,user,bank_id=bank.id)['banks'][0]
    request=payload(before)
    warnings.dismiss_warning(db,user,request);db.commit()
    warnings.dismiss_warning(db,user,request);db.commit()
    after=cashbook(db,user,bank_id=bank.id)['banks'][0]
    assert after['warning_dismissed'] and not after['verified']
    assert after['issues']==before['issues'] and after['entries']==before['entries']
    assert after['current_balance_pence']==before['current_balance_pence']
    events=list(db.scalars(select(AuditEvent).where(AuditEvent.action==warnings.ACTION)))
    assert len(events)==1 and events[0].actor_user_id==user.id and events[0].entity_id==str(bank.id)
    meta=json.loads(events[0].meta_json)
    assert meta['reason']==request.reason and meta['bank_name']==bank.name and meta['verification_unchanged']
    assert meta['issues']==before['issues'] and meta['warning_key']==request.warning_key
    assert warnings.ACTION in ACCOUNTS_AUDIT_ACTIONS
    assert 'Dismissed provisional cashbook warning' in format_audit_summary(action=warnings.ACTION,entity_type='firm_bank_account',entity_id=str(bank.id),meta=meta)
    assert 'A verified opening balance on or before this date is required.' in s.report(db,user,bank)['issues']
    from app.accounts_readiness import require_accounts_ready
    with pytest.raises(HTTPException):require_accounts_ready(db,bank.id)


def test_changed_findings_reappear_and_stale_dismissal_is_rejected():
    db,user,_,bank,_,_,_,leg=s.fixture()
    before=cashbook(db,user,bank_id=bank.id)['banks'][0];request=payload(before)
    warnings.dismiss_warning(db,user,request);db.commit()
    leg.amount_pence+=100;db.commit()
    after=cashbook(db,user,bank_id=bank.id)['banks'][0]
    assert not after['warning_dismissed'] and after['warning_key']!=before['warning_key']
    with pytest.raises(HTTPException) as err:warnings.dismiss_warning(db,user,request)
    assert err.value.status_code==409


def test_dismissal_is_separate_for_each_bank_and_historical_cutoff():
    db,user,_,bank,_,_,_,_=s.fixture()
    other=FirmBankAccount(name='Other bank',account_kind='client',is_active=True);db.add(other);db.flush()
    book=cashbook(db,user,bank_id=bank.id)['banks'][0]
    warnings.dismiss_warning(db,user,payload(book));db.commit()
    assert not cashbook(db,user,bank_id=other.id)['banks'][0]['warning_dismissed']
    historical=cashbook(db,user,bank_id=bank.id,date_to=s.AT)['banks'][0]
    assert not historical['warning_dismissed']
    warnings.dismiss_warning(db,user,payload(historical,date_to=s.AT));db.commit()
    assert cashbook(db,user,bank_id=bank.id)['banks'][0]['warning_dismissed']


def test_daily_date_change_alone_does_not_undo_dismissal(monkeypatch):
    db,user,_,bank,_,_,_,_=s.fixture()
    monkeypatch.setattr('app.cashbook_service.accounting_today',lambda:s.AT)
    book=cashbook(db,user,bank_id=bank.id)['banks'][0]
    warnings.dismiss_warning(db,user,payload(book));db.commit()
    monkeypatch.setattr('app.cashbook_service.accounting_today',lambda:s.AT+timedelta(days=1))
    assert cashbook(db,user,bank_id=bank.id)['banks'][0]['warning_dismissed']


def test_permission_and_reason_are_required():
    db,user,_,bank,_,_,_,_=s.fixture()
    book=cashbook(db,user,bank_id=bank.id)['banks'][0]
    category=UserPermissionCategory(name='Reports only',perm_reports=True,perm_admin=False)
    db.add(category);db.flush();reader=add_user(db,role=UserRole.user,permission_category_id=category.id)
    with pytest.raises(HTTPException) as err:warnings.dismiss_warning(db,reader,payload(book))
    assert err.value.status_code==403
    with pytest.raises(ValidationError):warnings.DismissCashbookWarning(bank_id=bank.id,warning_key=book['warning_key'],reason='   ')
    assert not db.scalar(select(AuditEvent).where(AuditEvent.action==warnings.ACTION))


def test_audit_failure_cannot_persist_dismissal(monkeypatch):
    db,user,_,bank,_,_,_,_=s.fixture();db.commit()
    book=cashbook(db,user,bank_id=bank.id)['banks'][0]
    original=warnings.log_event
    def fail(*args,**kw):
        original(*args,**kw)
        raise RuntimeError('Audit transaction interrupted')
    monkeypatch.setattr(warnings,'log_event',fail)
    with pytest.raises(RuntimeError):warnings.dismiss_warning(db,user,payload(book))
    db.rollback()
    assert not cashbook(db,user,bank_id=bank.id)['banks'][0]['warning_dismissed']


def test_resolved_warning_cannot_be_dismissed():
    db,user,_,bank,_,_,_,_=s.setup()
    assert not cashbook(db,user,bank_id=bank.id)['banks'][0]['warning_key']
    with pytest.raises(HTTPException) as err:
        warnings.dismiss_warning(db,user,warnings.DismissCashbookWarning(bank_id=bank.id,warning_key='0'*64,reason='No warning'))
    assert err.value.status_code==409


def test_dismissal_rechecks_complete_matter_access(monkeypatch):
    db,user,_,bank,_,_,_,_=s.fixture()
    book=cashbook(db,user,bank_id=bank.id)['banks'][0]
    def denied(*args,**kwargs):raise HTTPException(403, 'Matter restricted')
    monkeypatch.setattr('app.cashbook_service.require_case_access',denied)
    with pytest.raises(HTTPException) as err:warnings.dismiss_warning(db,user,payload(book))
    assert err.value.status_code==403
    assert not db.scalar(select(AuditEvent).where(AuditEvent.action==warnings.ACTION))
