"""Opening gates, explicit migration and immutable invoice evidence."""
import hashlib
import json
import uuid
from datetime import date
import pytest
from fastapi import HTTPException
from sqlalchemy import select, func
from app.models import (AccountInvoiceDocument, BankOpeningBalance, BankReconciliation,
                        FirmBankAccount, LedgerEntry, LedgerOperation, AuditEvent, UserPermissionCategory)
from app.accounts_workspace import setup_status, document_rows, document_content
from app.accounts_readiness import require_accounts_ready
from app.ledger_service import post_transaction, approve_ledger_pair
from app.schemas.ledger import LedgerPostCreate
from app.opening_migration import OpeningMigrationCreate, post_opening_migration
from tests.test_bank_integrity import fixture as bank_fixture
from tests.test_three_way import opening


def fixture(db=None):
    values=bank_fixture(db,ready=False)
    db,user,_,bank,*_=values
    bank.is_active=True
    category=UserPermissionCategory(name='Opening approver '+str(user.id),perm_admin=True,perm_reports=True,perm_approve_reconciliations=True)
    db.add(category);db.flush();user.permission_category_id=category.id;db.commit()
    return values


def payload(bank, **changes):
    values=dict(description='Explicit migration balance',amount_pence=2000,client_direction='credit',firm_bank_account_id=bank.id,payment_method='journal',accounting_classification='opening',transaction_date=date(2025,12,31))
    values.update(changes)
    return LedgerPostCreate(**values)


def migration(bank, matter, **changes):
    return OpeningMigrationCreate(case_id=matter.id,as_of=date(2025,12,31),reason='Checked migration schedule',idempotency_key=uuid.uuid4(),posting=payload(bank,**changes))


def count(db,model):return db.scalar(select(func.count()).select_from(model))


def test_all_inactive_banks_and_legacy_approvals_do_not_bypass_setup():
    db,user,_,bank,*_=fixture()
    bank.is_active=False
    old=BankReconciliation(firm_bank_account_id=bank.id,period_end_date=date(2024,12,31),statement_balance_pence=0,status='approved',prepared_by_user_id=user.id,approved_by_user_id=user.id)
    db.add(old);db.commit()
    status=setup_status(db,user)
    assert status['initial_setup_required'] and status['needs_setup']
    assert status['banks'][0]['state']=='needs_opening'
    assert old.status=='approved' and old.three_way_json is None
    assert document_rows(db,user,bank.id)
    with pytest.raises(HTTPException,match='Opening balances'):require_accounts_ready(db)


@pytest.mark.parametrize('kind',['client','office','anticipated','opening_classification'])
def test_normal_posting_cannot_bypass_initial_setup(kind):
    db,user,matter,bank,*_=fixture()
    p=payload(bank,transaction_date=None)
    if kind=='office':p=p.model_copy(update=dict(client_direction=None,office_direction='credit',firm_bank_account_id=None))
    if kind=='anticipated':p=p.model_copy(update=dict(anticipated=True,anticipated_for_date=date(2026,12,31)))
    before=count(db,LedgerEntry)
    with pytest.raises(HTTPException,match='Opening balances'):post_transaction(matter.id,p,user,db)
    assert count(db,LedgerEntry)==before


def test_controlled_migration_is_atomic_retry_safe_and_unlocks_only_after_verification():
    db,user,matter,bank,*_=fixture()
    request=migration(bank,matter)
    result=post_opening_migration(db,user,request);db.commit()
    assert result==post_opening_migration(db,user,request)
    assert count(db,LedgerOperation)==1
    assert count(db,BankOpeningBalance)==0 and setup_status(db,user)['initial_setup_required']
    assert count(db,AuditEvent)>=2
    entry=db.scalar(select(LedgerEntry).where(LedgerEntry.pair_id==uuid.UUID(result['pair_id'])))
    assert entry.accounting_classification=='opening' and entry.bank_evidence_amount_pence==2000
    assert entry.transaction_at.date()==date(2025,12,31) and entry.posted_at.date()!=date(2025,12,31)
    opening(db,user,bank,cash=2000,statement=2000);db.commit()
    assert not setup_status(db,user)['initial_setup_required']
    assert post_opening_migration(db,user,request)==result
    with pytest.raises(HTTPException,match='already has a verified'):post_opening_migration(db,user,migration(bank,matter))
    post_transaction(matter.id,payload(bank,transaction_date=None,accounting_classification='external',payment_method='bacs'),user,db)


@pytest.mark.parametrize('change',[{'office_direction':'credit'},{'anticipated':True,'anticipated_for_date':date(2025,12,31)},{'accounting_classification':None},{'transaction_date':date(2026,1,1)},{'transaction_date':None}])
def test_migration_requires_explicit_client_only_historical_classification(change):
    db,user,matter,bank,*_=fixture()
    with pytest.raises(HTTPException) as error:post_opening_migration(db,user,migration(bank,matter,**change))
    assert error.value.status_code==422 and count(db,LedgerOperation)==0


def test_migration_enforces_nominated_permission_periods_and_overdraft():
    db,user,matter,bank,*_=fixture()
    db.get(UserPermissionCategory,user.permission_category_id).perm_approve_reconciliations=False
    db.flush()
    with pytest.raises(HTTPException) as error:post_opening_migration(db,user,migration(bank,matter))
    assert error.value.status_code==403
    db.get(UserPermissionCategory,user.permission_category_id).perm_approve_reconciliations=True;db.flush()
    with pytest.raises(HTTPException,match='deficit'):post_opening_migration(db,user,migration(bank,matter,client_direction='debit',amount_pence=20000))
    db.add(BankReconciliation(firm_bank_account_id=bank.id,period_end_date=date(2025,12,31),status='approved',statement_balance_pence=0,prepared_by_user_id=user.id,approved_by_user_id=user.id));db.flush()
    with pytest.raises(HTTPException,match='approved|locked'):post_opening_migration(db,user,migration(bank,matter))


def test_migration_audit_failure_rolls_back_both_ledger_and_receipt(monkeypatch):
    db,user,matter,bank,*_=fixture();before=count(db,LedgerEntry);db.commit()
    request=migration(bank,matter)
    def fail(*a,**kw):raise RuntimeError('audit unavailable')
    monkeypatch.setattr('app.opening_migration.log_event',fail)
    with pytest.raises(RuntimeError,match='audit unavailable'):
        with db.begin_nested():post_opening_migration(db,user,request)
    assert count(db,LedgerEntry)==before and count(db,LedgerOperation)==0


def test_new_bank_is_blocked_without_relocking_existing_verified_banks():
    db,user,matter,bank,*_=fixture();opening(db,user,bank);db.commit()
    other=FirmBankAccount(name='New unverified client bank',account_kind='client',is_active=True)
    db.add(other);db.flush()
    status=setup_status(db,user)
    assert status['needs_setup'] and not status['initial_setup_required']
    require_accounts_ready(db,bank.id)
    with pytest.raises(HTTPException,match='this client bank'):post_transaction(matter.id,payload(other,transaction_date=None),user,db)
    # Existing pending records cannot evade the gate through approval.
    from app.models import LedgerAccount
    account=db.scalar(select(LedgerAccount).where(LedgerAccount.case_id==matter.id,LedgerAccount.account_type=='client'))
    pending=LedgerEntry(account_id=account.id,pair_id=uuid.uuid4(),firm_bank_account_id=other.id,payment_method='bacs',direction='credit',amount_pence=100,description='Historical pending',is_approved=False,is_anticipated=True,posted_by_user_id=user.id)
    db.add(pending);db.flush()
    with pytest.raises(HTTPException,match='this client bank'):approve_ledger_pair(matter.id,pending.pair_id,user,db)
    assert not pending.is_approved


def test_invoice_original_survives_matter_file_edits_and_cannot_be_mutated(tmp_path,monkeypatch):
    db,user,matter,bank,*_=fixture();opening(db,user,bank);db.commit()
    from app import invoice_document_service as docs, file_storage
    monkeypatch.setattr(docs,'FILES_ROOT',tmp_path);monkeypatch.setattr(file_storage,'FILES_ROOT',tmp_path)
    # The isolated migration schema has no optional global precedent catalogue.
    monkeypatch.setattr(docs,'load_global_precedent_docx_bytes',lambda *args:None)
    from app.invoice_service import create_case_invoice,approve_case_invoice
    from tests.test_invoice_service import _invoice_payload
    from app.models import File
    inv=create_case_invoice(matter.id,_invoice_payload(credit_user_id=user.id),user,db)
    assert not list(db.scalars(select(AccountInvoiceDocument)))
    approve_case_invoice(matter.id,inv.id,user,db);db.commit()
    from app.models import CaseInvoice
    inv=db.get(CaseInvoice,inv.id)
    archive=db.scalar(select(AccountInvoiceDocument).where(AccountInvoiceDocument.invoice_id==inv.id))
    assert archive.provenance=='approval_original'
    original=bytes(archive.content)
    file=db.get(File,inv.document_file_id);(tmp_path/file.storage_path).write_bytes(b'Later edited matter copy')
    assert docs.read_invoice_document_bytes(inv,matter,db)[0]==original
    listed=next(r for r in document_rows(db,user) if r['kind']=='invoice')
    assert listed['case_id']==str(matter.id) and 'Approved original' in listed['status']
    assert document_content(db,user,listed['id'])[0]==original
    assert hashlib.sha256(original).hexdigest()==archive.sha256
    with pytest.raises(ValueError,match='immutable'):
        with db.begin_nested():archive.content=b'changed';db.flush()
    assert bytes(db.get(AccountInvoiceDocument,archive.id).content)==original
    from app.models import UserRole
    category=UserPermissionCategory(name='Invoice only '+str(user.id),perm_approve_invoices=True,perm_reports=False,perm_admin=False,perm_fee_earner=False)
    db.add(category);db.flush();user.role=UserRole.user;user.permission_category_id=category.id;db.flush()
    scoped=document_rows(db,user)
    assert len(scoped)==1 and scoped[0]['kind']=='invoice'
    assert document_content(db,user,scoped[0]['id'])[0]==original
    with pytest.raises(HTTPException) as error:document_content(db,user,'opening:'+str(db.scalar(select(BankOpeningBalance.id))))
    assert error.value.status_code==403



def test_legacy_invoice_backfill_is_honest_idempotent_and_never_regenerates(tmp_path,monkeypatch):
    from datetime import datetime,timezone
    from app.models import CaseInvoice,File,FileCategory
    from app import invoice_archive,file_storage
    db,user,matter,bank,*_=fixture()
    monkeypatch.setattr(invoice_archive,'FILES_ROOT',tmp_path);monkeypatch.setattr(file_storage,'FILES_ROOT',tmp_path)
    body=b'Existing saved invoice version, not a reconstructed original'
    path=tmp_path/'legacy.docx';path.write_bytes(body)
    file=File(case_id=matter.id,owner_id=user.id,category=FileCategory.case_document,storage_path='legacy.docx',original_filename='Legacy invoice.docx',mime_type='application/octet-stream',size_bytes=len(body),version=2,checksum=hashlib.sha256(body).hexdigest())
    db.add(file);db.flush()
    inv=CaseInvoice(case_id=matter.id,invoice_number='LEGACY-1',status='approved',total_pence=100,document_file_id=file.id,approved_at=datetime.now(timezone.utc))
    missing=CaseInvoice(case_id=matter.id,invoice_number='LEGACY-2',status='approved',total_pence=100,approved_at=datetime.now(timezone.utc))
    undated=CaseInvoice(case_id=matter.id,invoice_number='LEGACY-3',status='approved',total_pence=100)
    db.add_all([inv,missing,undated]);db.commit()
    before=(inv.document_file_id,inv.approved_at,inv.status,file.version,file.checksum)
    result=invoice_archive.retain_existing_invoices(db);db.commit()
    assert result==dict(retained=1,unavailable=2,already_retained=0)
    archive=invoice_archive.retained_invoice(db,inv.id)
    assert archive.provenance=='legacy_saved_copy' and bytes(archive.content)==body
    assert invoice_archive.retain_existing_invoices(db)==dict(retained=0,unavailable=2,already_retained=1)
    assert before==(inv.document_file_id,inv.approved_at,inv.status,file.version,file.checksum)
    rows=[row for row in document_rows(db,user) if row['kind']=='invoice']
    assert len(rows)==3 and sum(row['download'] for row in rows)==1
    assert any('approval original not verified' in row['status'] for row in rows)
    # The historical files are neither edited nor rendered again.
    assert path.read_bytes()==body


def test_document_preview_retains_saved_values_versions_and_permissions():
    from app.accounts_workspace import document_preview,group_documents
    from app.models import AccountReconciliationDocument,CaseLockMode,UserRole
    from datetime import datetime,timezone,timedelta
    db,user,matter,bank,*_=fixture()
    source=uuid.uuid4()
    docs=[]
    for n,status in enumerate(['draft','approved']):
        record=dict(firm_bank_account_id=str(bank.id),period_end_date='2026-01-31',status=status,
                    three_way_json=json.dumps(dict(cashbook_balance_pence=12345+n,clients=[dict(case_id=str(matter.id),balance_pence=12345+n)])))
        body=json.dumps(record,sort_keys=True)
        row=AccountReconciliationDocument(source_kind='bank',source_id=source,bank_id=bank.id,bank_name=bank.name,period_end_date=date(2026,1,31),status=status,record_json=body,sha256=hashlib.sha256(body.encode()).hexdigest(),created_at=datetime.now(timezone.utc)+timedelta(seconds=n))
        db.add(row);db.flush();docs.append(row)
    db.commit()
    group=next(r for r in group_documents(document_rows(db,user)) if r['kind']=='record')
    assert group['version_count']==2 and group['versions'][0]['status']=='approved' and group['versions'][1]['status']=='draft'
    # Filtering must preserve the original version number.
    assert group_documents([group['versions'][0]])[0]['version']==2
    for n,row in enumerate(docs):
        result=document_preview(db,user,'record:'+str(row.id))['record']
        assert json.loads(result['three_way_json'])['cashbook_balance_pence']==12345+n
        assert result['status']==row.status
        assert document_content(db,user,'record:'+str(row.id))[0]==row.record_json.encode()
    from tests.ledger_test_helpers import add_user
    category=UserPermissionCategory(name='Preview reviewer '+str(uuid.uuid4()),perm_reports=True,perm_post_client=True,perm_approve_payments=True,perm_admin=False,perm_fee_earner=False)
    db.add(category);db.flush()
    restricted=add_user(db,role=UserRole.user,permission_category_id=category.id)
    matter.lock_mode=CaseLockMode.allow_list;db.commit()
    with pytest.raises(HTTPException) as error:document_preview(db,restricted,'record:'+str(docs[0].id))
    assert error.value.status_code in (403,404)
    assert document_preview(db,user,'record:'+str(docs[0].id))['record']['status']=='draft'
