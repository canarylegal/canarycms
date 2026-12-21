"""Accounting disagreements, cutover evidence and report lifecycle regressions."""
import json
import uuid
from datetime import date, datetime, timezone
import pytest
from fastapi import HTTPException
from sqlalchemy import select
from app import three_way_service as svc
from app.bank_posting_evidence import capture_bank_evidence
from app.bank_matching_service import suggested_matches, match_line
from app.models import LedgerEntry, FirmBankAccount, BankStatementLine, InterMatterJournal
from app.schemas.three_way import OpeningIn, ReportIn
from app.routers.three_way import save as save_report
from app.bank_recon_service import approve_bank_reconciliation, reopen_bank_reconciliation, import_statement
from app.ledger_service import post_transaction
from app.ledger_operations import reverse_posting
from app.schemas.ledger import LedgerPostCreate, LedgerReversalCreate
from tests.test_bank_integrity import fixture as bank_fixture, new_leg, new_line

def fixture(db=None):
    return bank_fixture(db, ready=False)
from tests.ledger_test_helpers import add_case

AT = date(2026, 1, 31)
BEFORE = date(2025, 12, 31)
JAN = datetime(2026, 1, 15, tzinfo=timezone.utc)


def setup():
    db, user, matter, bank, account, imp, line, leg = fixture()
    leg.posted_at = JAN
    leg.accounting_classification = 'external'
    capture_bank_evidence(leg, JAN)
    db.commit()
    opening(db, user, bank)
    return db, user, matter, bank, account, imp, line, leg


def save(payload, user, db):
    # Ordinary scenarios carry a retained synthetic original. Missing-evidence tests
    # call the actual route directly, rather than weakening the approval policy.
    if not payload.evidence_ids:
        from app.statement_evidence_service import retain
        retained = retain(db, user, payload.firm_bank_account_id, payload.period_end_date,
            'synthetic-statement.pdf', b'%PDF-1.4\nSynthetic fixture statement\n%%EOF', False)
        payload = payload.model_copy(update={'evidence_ids': [uuid.UUID(retained['evidence']['id'])]})
    return save_report(payload, user, db)


def opening(db, user, bank, at=BEFORE, cash=0, statement=0, outstanding=None, previous=None):
    if user.permission_category_id is None and user.role == 'admin':
        from app.models import UserPermissionCategory
        category = UserPermissionCategory(name='Synthetic nominated approver '+str(user.id), perm_approve_reconciliations=True, perm_admin=True, perm_reports=True)
        db.add(category); db.flush(); user.permission_category_id=category.id; db.flush()
    from app.statement_evidence_service import retain
    retained=retain(db,user,bank.id,at,'opening-statement.pdf',b'%PDF-1.4\nSynthetic opening statement\n%%EOF',False)
    return svc.verify_opening(db, user, OpeningIn(evidence_ids=[uuid.UUID(retained['evidence']['id'])],firm_bank_account_id=bank.id, as_of=at,
        cashbook_balance_pence=cash, statement_balance_pence=statement,
        outstanding=outstanding or {}, reference='Verified bank statement and client schedule',
        reason='Professional cutover verification', previous_id=previous))


def report(db, user, bank, balance=10000, timing=None, at=AT):
    return svc.calculate(db, user, bank.id, at, balance, 'January statement page 4', timing or {})


def match(db, user, line, leg):
    return match_line(db, line_id=line.id, ledger_pair_id=leg.pair_id, actor=user, expected_version=line.version)


def evidence(leg, classification='external'):
    leg.accounting_classification = classification
    capture_bank_evidence(leg, leg.recognised_at or leg.posted_at)


def test_successful_three_way_and_independent_amount_check():
    db, user, _, bank, _, _, line, leg = setup()
    match(db, user, line, leg)
    r = report(db, user, bank)
    assert r['issues'] == []
    assert r['adjusted_bank_balance_pence'] == r['cashbook_balance_pence'] == r['client_ledger_total_pence'] == 10000
    # Simulate legacy corruption: the captured bank amount remains unchanged.
    leg.amount_pence = 9000; db.flush()
    r = report(db, user, bank)
    assert r['cashbook_balance_pence'] == 10000
    assert r['client_ledger_total_pence'] == 9000
    assert r['cashbook_to_ledger_difference_pence'] == 1000
    assert any('amount disagrees' in s for s in r['issues'])


def test_receipts_payments_require_individual_timing_evidence():
    db, user, _, bank, account, _, line, receipt = setup()
    db.delete(line)
    payment = new_leg(db, account, bank, user, -3000, JAN); evidence(payment)
    db.flush()
    r = report(db, user, bank, balance=0)
    assert r['bank_to_cashbook_difference_pence'] == -7000
    assert r['adjusted_bank_balance_pence'] == 0
    r = report(db, user, bank, balance=0, timing={str(receipt.pair_id):'Cheque deposited, clears February', str(payment.pair_id):'Cheque not presented'})
    assert r['issues'] == []
    assert r['adjusted_bank_balance_pence'] == r['cashbook_balance_pence'] == 7000


def test_unexplained_receipt_does_not_cancel_difference_even_if_ignored():
    db, user, _, bank, _, _, line, leg = setup()
    match(db, user, line, leg)
    from app.models import BankStatementImport
    extra = new_line(db, db.get(BankStatementImport, line.import_id), 2000)
    for ignored in (False, True):
        extra.ignored=ignored; db.flush()
        r = report(db,user,bank,balance=12000)
        assert r['bank_to_cashbook_difference_pence'] == 2000
        assert len(r['unmatched']) == 1
        assert r['issues']


@pytest.mark.parametrize('damage', ['missing_bank','other_bank','negative','ambiguous','opening'])
def test_incorrect_and_missing_allocations_are_flagged(damage):
    if damage in ('ambiguous', 'opening'):
        db, user, _, bank, _, _, line, leg = fixture()
        opening(db, user, bank)
    else:
        db, user, _, bank, _, _, line, leg = setup()
    if damage == 'missing_bank': leg.firm_bank_account_id=None
    if damage == 'other_bank':
        other=FirmBankAccount(name='Other',account_kind='client');db.add(other);db.flush();leg.firm_bank_account_id=other.id
    if damage == 'negative': leg.direction='debit'
    if damage == 'ambiguous': leg.accounting_classification=None;leg.bank_evidence_amount_pence=None
    if damage == 'opening':leg.accounting_classification='opening'
    db.flush()
    r=report(db,user,bank)
    assert r['issues']
    if damage in ('missing_bank','other_bank','negative'):
        assert r['cashbook_to_ledger_difference_pence'] != 0


def test_internal_transfer_has_zero_cash_and_no_statement_requirement():
    db,user,matter,bank,account,_,line,leg=setup();match(db,user,line,leg)
    other=add_case(db,fee_earner_user_id=user.id)
    from app.inter_matter_journal_service import create_inter_matter_journal
    from app.schemas.bank import InterMatterJournalCreate
    bank.is_active=True;db.flush()
    transfer=create_inter_matter_journal(db,payload=InterMatterJournalCreate(from_case_id=matter.id,
        to_case_id=other.id,amount_pence=2000,description='Move allocation',firm_bank_account_id=bank.id),user=user)
    # Use actual operation date for report, as production does.
    r=report(db,user,bank,at=date.today())
    assert r['cashbook_balance_pence'] == r['client_ledger_total_pence'] == 10000
    assert r['outstanding'] == [] and r['issues'] == []
    legs=list(db.scalars(select(LedgerEntry).where(LedgerEntry.pair_id.in_([transfer.from_pair_id,transfer.to_pair_id]))))
    assert {l.bank_evidence_amount_pence for l in legs} == {0}


def test_client_to_office_capture_and_reversal_do_not_create_fake_timing_items():
    db,user,matter,bank,_,_,line,leg=setup();match(db,user,line,leg);bank.is_active=True
    result=post_transaction(matter.id, LedgerPostCreate(description='Transfer to office', amount_pence=2000,
        client_direction='debit',office_direction='credit',firm_bank_account_id=bank.id,payment_method='bacs',contact_label='N/A'),user,db)
    legs=list(db.scalars(select(LedgerEntry).where(LedgerEntry.pair_id==result.pair_id)))
    assert sorted([l.bank_evidence_amount_pence for l in legs if l.bank_evidence_amount_pence is not None]) == [-2000]
    reverse_posting(db,case_id=matter.id,pair_id=result.pair_id,payload=LedgerReversalCreate(idempotency_key=uuid.uuid4(),reason='Cancelled before payment'),user=user)
    r=report(db,user,bank,at=date.today())
    assert r['cashbook_balance_pence'] == 10000 and r['outstanding'] == []


def test_historical_future_match_and_later_posting_do_not_leak_back():
    db,user,_,bank,account,_,line,leg=setup()
    line.statement_date=date(2026,2,2);match(db,user,line,leg)
    later=new_leg(db,account,bank,user,8000,datetime(2026,2,2,tzinfo=timezone.utc));evidence(later);db.flush()
    r=report(db,user,bank,balance=0,timing={str(leg.pair_id):'Cleared 2 February'})
    assert r['cashbook_balance_pence']==10000 and r['issues']==[]


def test_migrated_opening_and_outstanding_receipt_are_not_counted_twice():
    db,user,_,bank,_,_,line,leg=fixture()
    leg.posted_at=datetime(2025,12,20,tzinfo=timezone.utc)
    # No classification is inferred for this legacy row.
    line.statement_date=date(2026,1,5);db.commit()
    row=opening(db,user,bank,cash=10000,statement=0,outstanding={leg.pair_id:'Cheque lodged before migration'})
    r=report(db,user,bank,balance=0,timing={str(leg.pair_id):'Still uncleared'},at=BEFORE)
    assert r['cashbook_balance_pence']==10000 and r['cashbook']==[] and r['issues']==[]
    match(db,user,line,leg)
    r=report(db,user,bank)
    assert r['issues']==[] and r['cashbook_balance_pence']==10000 and r['outstanding']==[]
    assert leg.accounting_classification is None
    assert row.cashbook_balance_pence==10000


def test_ambiguous_suggestions_never_match_automatically():
    db,user,_,bank,account,_,line,leg=setup()
    other=new_leg(db,account,bank,user,10000,JAN);evidence(other);db.flush()
    r=suggested_matches(db,line_id=line.id,actor=user)
    assert r['ambiguous'] and len(r['candidates'])==2
    assert line.matched_pair_id is None
    match(db,user,line,leg)
    assert suggested_matches(db,line_id=line.id,actor=user)['candidates']==[]


def test_duplicate_and_overlapping_statement_imports():
    db,user,_,bank,_,_,_,_=setup()
    content=b'Date,Amount,Description\n2026-01-15,20.00,Same transaction\n'
    import_statement(db,firm_bank_account_id=bank.id,filename='a.csv',content=content,actor=user)
    with pytest.raises(HTTPException,match='already been imported'):
        import_statement(db,firm_bank_account_id=bank.id,filename='b.csv',content=content,actor=user)
    import_statement(db,firm_bank_account_id=bank.id,filename='c.csv',content=content+b'\n',actor=user)
    assert any('overlapping' in s for s in report(db,user,bank)['issues'])


def test_approval_reopening_and_immutable_snapshot(monkeypatch):
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    row=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Statement'),user,db)
    from app.models import BankReconciliation
    record=db.get(BankReconciliation,uuid.UUID(row['id']))
    approve_bank_reconciliation(db,actor=user,row=record,expected_version=0);db.commit()
    from app.financial_report_snapshots import latest_snapshot
    original=latest_snapshot(db,'bank',record.id);raw=bytes(original.archive_bytes)
    reopen_bank_reconciliation(db,actor=user,row=record,expected_version=1,reason='Correction review');db.commit()
    row=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=11000,reference='Corrected statement',expected_version=2),user,db)
    with pytest.raises(HTTPException,match='Resolve|Notes'):
        approve_bank_reconciliation(db,actor=user,row=record,expected_version=row['version'])
    db.rollback()
    assert bytes(original.archive_bytes)==raw
    assert json.loads(record.three_way_json)['bank_to_cashbook_difference_pence']==1000
    corrected=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,
        reference='Verified corrected statement',expected_version=record.version),user,db)
    approve_bank_reconciliation(db,actor=user,row=record,expected_version=corrected['version']);db.commit()
    revision=latest_snapshot(db,'bank',record.id)
    assert revision.version==2 and revision.previous_id==original.id
    assert bytes(original.archive_bytes)==raw


def test_anticipated_transactions_do_not_have_bank_evidence_until_approved():
    db,user,matter,bank,_,_,_,_=setup();bank.is_active=True;db.flush()
    result=post_transaction(matter.id,LedgerPostCreate(description='Anticipated receipt',amount_pence=3000,
        client_direction='credit',contact_label='N/A',firm_bank_account_id=bank.id,payment_method='bacs',
        anticipated=True,anticipated_for_date=AT,accounting_classification='external'),user,db)
    leg=db.scalar(select(LedgerEntry).where(LedgerEntry.pair_id==result.pair_id))
    assert leg.bank_evidence_at is None and leg.bank_evidence_amount_pence is None
    from app.ledger_service import approve_ledger_pair
    approve_ledger_pair(matter.id,result.pair_id,user,db)
    assert leg.bank_evidence_amount_pence==3000 and leg.bank_evidence_at==leg.recognised_at


def test_bank_and_matter_dates_use_independent_cutoffs():
    db,user,_,bank,_,_,_,leg=setup()
    leg.recognised_at=datetime(2026,2,2,tzinfo=timezone.utc);db.flush()
    r=report(db,user,bank)
    assert r['cashbook_balance_pence']==10000 and r['client_ledger_total_pence']==0
    assert any('recognition dates disagree' in issue for issue in r['issues'])


def test_other_bank_cannot_offset_a_difference():
    db,user,matter,bank,account,_,line,leg=setup();match(db,user,line,leg)
    other=FirmBankAccount(name='Separate client account',account_kind='client');db.add(other);db.flush()
    extra=new_leg(db,account,other,user,2500,JAN);evidence(extra);db.flush()
    r=report(db,user,bank)
    assert r['cashbook_balance_pence']==r['client_ledger_total_pence']==10000
    assert r['issues']==[]
    r=report(db,user,other,balance=0)
    assert r['cashbook_balance_pence']==r['client_ledger_total_pence']==2500
    assert r['bank_to_cashbook_difference_pence']==-2500


def test_opening_balance_and_outstanding_amounts_must_agree():
    db,user,_,bank,_,_,_,_=fixture()
    with pytest.raises(HTTPException,match='client schedule'):
        opening(db,user,bank,at=AT,cash=9000,statement=9000)
    with pytest.raises(HTTPException,match='Opening statement'):
        opening(db,user,bank,at=AT,cash=10000,statement=9000)


def test_failed_posting_audit_rolls_back_bank_evidence_together(monkeypatch):
    db,user,matter,bank,_,_,_,_=setup();bank.is_active=True;db.commit()
    import app.ledger_operations as ops
    monkeypatch.setattr(ops,'log_ledger_post',lambda *a,**k: (_ for _ in ()).throw(RuntimeError('audit unavailable')))
    with pytest.raises(RuntimeError,match='audit unavailable'):
        ops.post_ledger_operation(matter.id,LedgerPostCreate(description='Atomic bank evidence probe',amount_pence=3000,
            client_direction='credit',contact_label='N/A',firm_bank_account_id=bank.id,payment_method='bacs'),user,db)
    db.rollback()
    assert db.scalar(select(LedgerEntry.id).where(LedgerEntry.description=='Atomic bank evidence probe')) is None


def test_approval_requires_refresh_when_sources_change_even_if_totals_still_agree():
    db,user,_,bank,account,_,line,leg=setup();match(db,user,line,leg)
    result=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Statement'),user,db)
    leg.description='Corrected descriptive evidence';db.commit()
    from app.models import BankReconciliation
    row=db.get(BankReconciliation,uuid.UUID(result['id']))
    with pytest.raises(HTTPException,match='evidence changed'):
        approve_bank_reconciliation(db,actor=user,row=row,expected_version=0)
    db.rollback()
    assert row.status=='draft'


def test_existing_approved_legacy_reports_are_not_reclassified():
    from app.bank_recon_service import create_bank_reconciliation
    from app.models import BankReconciliation
    from app.routers.three_way import output
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    legacy=create_bank_reconciliation(db,actor=user,firm_bank_account_id=bank.id,period_end_date=AT,
        statement_balance_pence=10000,notes=None)
    approve_bank_reconciliation(db,actor=user,row=legacy,expected_version=0);db.commit()
    assert legacy.three_way_json is None
    assert output(db,legacy)['format']=='legacy_bank_reconciliation'
    with pytest.raises(HTTPException,match='Reopen'):
        save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='New statement',expected_version=1),user,db)
    db.rollback()
    assert db.get(BankReconciliation,legacy.id).status=='approved'


def test_overlapping_import_requires_explicit_duplicate_evidence_and_can_be_restored():
    from app.bank_matching_service import confirm_duplicate_line, ignore_line
    db,user,_,bank,_,imp,line,leg=setup();match(db,user,line,leg)
    duplicate=new_line(db,imp);db.flush()
    r=report(db,user,bank)
    assert len(r['unmatched'])==1
    confirm_duplicate_line(db,line_id=duplicate.id,original_line_id=line.id,expected_version=0,
                           reason='Same bank transaction reimported in overlapping CSV',actor=user)
    r=report(db,user,bank)
    assert r['issues']==[] and len(r['confirmed_duplicates'])==1
    assert r['bank_to_cashbook_difference_pence']==0
    ignore_line(db,line_id=duplicate.id,actor=user,expected_version=1,ignored=False)
    assert duplicate.duplicate_of_id is None
    assert report(db,user,bank)['issues']


def test_duplicate_confirmation_rejects_different_amount_or_unmatched_original():
    from app.bank_matching_service import confirm_duplicate_line
    db,user,_,bank,_,imp,line,leg=setup()
    duplicate=new_line(db,imp);db.flush()
    with pytest.raises(HTTPException,match='identical, matched original'):
        confirm_duplicate_line(db,line_id=duplicate.id,original_line_id=line.id,expected_version=0,reason='Review',actor=user)
    match(db,user,line,leg);duplicate.amount_pence=20000;db.flush()
    with pytest.raises(HTTPException,match='identical, matched original'):
        confirm_duplicate_line(db,line_id=duplicate.id,original_line_id=line.id,expected_version=0,reason='Review',actor=user)
    assert not duplicate.ignored


def test_legacy_approval_endpoint_cannot_bypass_three_way_matter_access():
    from tests.ledger_test_helpers import add_user, add_cashier_category
    from app.models import BankReconciliation, CaseLockMode, UserRole
    db,user,matter,bank,_,_,line,leg=setup();match(db,user,line,leg)
    result=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Statement'),user,db)
    from app.models import UserPermissionCategory
    category = UserPermissionCategory(name=f'Three-way reviewer {uuid.uuid4()}', perm_fee_earner=False,
        perm_post_client=True, perm_post_office=True, perm_approve_payments=True, perm_approve_invoices=True, perm_admin=False)
    db.add(category); db.flush()
    cashier=add_user(db,role=UserRole.user,permission_category_id=category.id)
    matter.lock_mode=CaseLockMode.allow_list;db.commit()
    row=db.get(BankReconciliation,uuid.UUID(result['id']))
    with pytest.raises(HTTPException) as denied:
        approve_bank_reconciliation(db,actor=cashier,row=row,expected_version=0)
    assert denied.value.status_code in (403,404)
    assert row.status=='draft'


def test_financial_diagnostics_use_three_way_arithmetic_for_new_reports():
    from app.financial_validation import validate_financial_data
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=11000,
        reference='Bank statement with unresolved difference'),user,db)
    diagnostics = validate_financial_data(db)
    assert not any(item['code'].startswith('saved_') for item in diagnostics['findings'])


def test_banking_permission_does_not_bypass_run_reports_permission():
    from tests.ledger_test_helpers import add_user
    from app.models import BankReconciliation, UserPermissionCategory, UserRole
    from app.routers.three_way import history, opening_candidates
    db, user, _, bank, _, _, line, leg = setup()
    category = UserPermissionCategory(name=f'Banking only {uuid.uuid4()}',
        perm_approve_payments=True, perm_reports=False, perm_fee_earner=False, perm_admin=False)
    db.add(category); db.flush()
    cashier = add_user(db, role=UserRole.user, permission_category_id=category.id)
    # Banking remains available; moving formal reports does not remove matching access.
    match(db, cashier, line, leg)
    saved = save(ReportIn(firm_bank_account_id=bank.id, period_end_date=AT,
        statement_balance_pence=10000, reference='Statement'), user, db)
    row = db.get(BankReconciliation, uuid.UUID(saved['id']))
    operations = (
        lambda: report(db, cashier, bank),
        lambda: opening(db, cashier, bank),
        lambda: history(cashier, db),
        lambda: opening_candidates(bank.id, str(BEFORE), cashier, db),
        lambda: svc.authorise_report(db, row, cashier),
        lambda: approve_bank_reconciliation(db, actor=cashier, row=row, expected_version=0),
    )
    for operation in operations:
        with pytest.raises(HTTPException, match='permission to run reports') as denied:
            operation()
        assert denied.value.status_code == 403
    assert row.status == 'draft'
    category.perm_reports = True; db.flush()
    assert report(db, cashier, bank)['issues'] == []
    approve_bank_reconciliation(db, actor=user, row=row, expected_version=0)
    db.commit()
    from app.financial_report_snapshots import download_snapshot, latest_snapshot
    snapshot = latest_snapshot(db, 'bank', row.id)
    category.perm_reports = False; db.flush()
    with pytest.raises(HTTPException, match='permission to run reports'):
        download_snapshot(db, snapshot, cashier)
    category.perm_reports = True; db.flush()
    assert download_snapshot(db, snapshot, cashier)[0] == bytes(snapshot.archive_bytes)


def test_readable_formal_report_and_exact_archived_printable_preview(monkeypatch):
    from app.financial_snapshot_capture import capture_data, render_bank_html
    from app.routers.three_way import report as download_report, opening_candidates
    from app.models import BankReconciliation
    from io import BytesIO
    from zipfile import ZipFile
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    user.display_name='Cashier <One>'
    bank.sort_code=None;bank.account_number_last4=None
    saved=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Statement'),user,db)
    record=db.get(BankReconciliation,uuid.UUID(saved['id']))
    data=capture_data(db,'bank',record)
    draft=json.loads(data['reconciliation'][0]['three_way_json'])
    draft['outstanding']=[dict(date=str(AT),description='Cheque',amount_pence=-2000,reason='',confirmed=False),dict(date=str(AT),description='Receipt',amount_pence=1000,confirmed=True)]
    data['reconciliation'][0]['three_way_json']=json.dumps(draft)
    html=render_bank_html(data).decode()
    assert '-£20.00' in html and '£-20.00' not in html
    assert '<td>No</td>' in html and '<td>Yes</td>' in html
    assert '<p>None.</p>' in html and 'Not yet approved.' in html
    assert 'verified by Cashier &lt;One&gt;' in html and 'ending  ·' not in html
    assert '<td>False</td>' not in html and str(AT) not in html
    assert opening_candidates(bank.id,str(AT),user,db)['previous']['reference']
    approve_bank_reconciliation(db,actor=user,row=record,expected_version=0);db.commit()
    archive=download_report(record.id,user,db).body
    with ZipFile(BytesIO(archive)) as zipped: expected=zipped.read('report.html')
    user.display_name='Changed after approval';db.commit()
    monkeypatch.setattr('app.routers.three_way.render_bank_html',lambda *_: (_ for _ in ()).throw(AssertionError('Must not re-render')))
    preview=download_report(record.id,user,db,printable=True)
    assert preview.body==expected
    assert download_report(record.id,user,db).body==archive


def test_statement_import_retains_original_and_reuses_exact_import_without_duplicates():
    from app.statement_evidence_service import retain, selected_evidence
    from app.models import BankStatementImport, BankStatementEvidence
    db,user,_,bank,_,_,_,_=setup()
    content=b'Date,Description,Amount\n2026-01-30,Retained receipt,25.00\n'
    first=retain(db,user,bank.id,AT,'january.csv',content,True)
    second=retain(db,user,bank.id,AT,'january-copy.csv',content,True)
    assert first['evidence']==second['evidence']
    assert 'already imported' in second['warnings'][0]
    assert len(list(db.scalars(select(BankStatementImport).where(BankStatementImport.content_sha256==first['evidence']['sha256']))))==1
    row=db.get(BankStatementEvidence,uuid.UUID(first['evidence']['id']))
    assert row.content==content
    assert selected_evidence(db,bank.id,[row.id])[0]['period_to']=='2026-01-30'
    overlap=retain(db,user,bank.id,AT,'overlap.csv',content+b'\n',True)
    assert overlap['evidence']['import_id']!=first['evidence']['import_id']
    assert len(report(db,user,bank,balance=15000)['unmatched'])==3


def test_statement_attachment_approval_archive_and_reopening_preserve_original_bytes():
    from io import BytesIO
    from zipfile import ZipFile
    from app.statement_evidence_service import retain
    from app.models import BankReconciliation
    from app.routers.three_way import report as download_report
    from app.financial_report_snapshots import latest_snapshot, verify_snapshot
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    content=b'%PDF-1.4\nSynthetic statement evidence\n%%EOF'
    item=retain(db,user,bank.id,AT,'statement.pdf',content)['evidence']
    payload=ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='January statement page 1',evidence_ids=[item['id']])
    saved=save(payload,user,db);row=db.get(BankReconciliation,uuid.UUID(saved['id']))
    approve_bank_reconciliation(db,actor=user,row=row,expected_version=row.version);db.commit()
    first=download_report(row.id,user,db).body
    with ZipFile(BytesIO(first)) as archive:
        assert archive.read(f"statements/{item['id']}/statement.pdf")==content
        assert 'statement.pdf' in archive.read('report.html').decode()
    snapshot=latest_snapshot(db,'bank',row.id)
    assert verify_snapshot(snapshot)['renderer_version']==4
    with pytest.raises(HTTPException,match='approved'):
        retain(db,user,bank.id,AT,'new.pdf',content+b'new')
    reopen_bank_reconciliation(db,actor=user,row=row,expected_version=row.version,reason='Review evidence')
    payload.expected_version=row.version;payload.evidence_ids=[]
    save_report(payload,user,db)
    with pytest.raises(HTTPException,match='Retain'):
        approve_bank_reconciliation(db,actor=user,row=row,expected_version=row.version)
    assert verify_snapshot(snapshot)['version']==1
    assert bytes(snapshot.archive_bytes)==first
    payload.expected_version=row.version;payload.evidence_ids=[item['id']]
    save_report(payload,user,db)
    approve_bank_reconciliation(db,actor=user,row=row,expected_version=row.version);db.commit()
    with ZipFile(BytesIO(download_report(row.id,user,db).body)) as archive:
        assert archive.read(f"statements/{item['id']}/statement.pdf")==content


def test_statement_attachment_rejects_wrong_bank_and_detects_tampering():
    from app.statement_evidence_service import retain, selected_evidence
    from app.models import BankStatementEvidence
    db,user,_,bank,_,_,_,_=setup()
    item=retain(db,user,bank.id,AT,'source.csv',b'Date,Amount\n2026-01-31,100\n')['evidence']
    other=FirmBankAccount(name='Other bank',account_kind='client');db.add(other);db.flush()
    with pytest.raises(HTTPException,match='selected bank'):
        selected_evidence(db,other.id,[item['id']])
    row=db.get(BankStatementEvidence,uuid.UUID(item['id']))
    # In-memory corruption should fail closed even before a database constraint acts.
    row.content=b'changed'
    with db.no_autoflush:
        with pytest.raises(HTTPException,match='integrity'):
            selected_evidence(db,bank.id,[item['id']])
    db.rollback()


@pytest.mark.parametrize('name,content,import_it',[
    ('statement.html',b'<script>bad()</script>',False),('fake.pdf',b'not a PDF',False),
    ('empty.csv',b'',False),('statement.pdf',b'%PDF-1.4\n%%EOF',True),
    ('invalid.csv',b'Date,Amount\n2026-01-31,not-a-number\n',True),
])
def test_invalid_statement_upload_does_not_leave_imports_or_evidence(name,content,import_it):
    from app.statement_evidence_service import retain
    from app.models import BankStatementEvidence, BankStatementImport
    db,user,_,bank,_,_,_,_=setup();db.commit()
    before=list(db.scalars(select(BankStatementImport.id)))
    before_evidence=list(db.scalars(select(BankStatementEvidence.id)))
    with pytest.raises(HTTPException):
        retain(db,user,bank.id,AT,name,content,import_it)
    db.rollback()
    assert list(db.scalars(select(BankStatementImport.id)))==before
    assert list(db.scalars(select(BankStatementEvidence.id)))==before_evidence


def test_statement_upload_scanning_and_permissions_are_enforced(monkeypatch):
    import asyncio
    from io import BytesIO
    from starlette.datastructures import UploadFile
    from app.routers.three_way import upload_statement_evidence, list_statement_evidence, download_statement_evidence
    from app.statement_evidence_service import retain
    from app.models import BankStatementEvidence
    db,user,_,bank,_,_,_,_=setup()
    before_evidence=list(db.scalars(select(BankStatementEvidence.id)))
    async def reject(_): raise HTTPException(503,'Security scan unavailable')
    monkeypatch.setattr('app.upload_scanning.scan_upload_async',reject)
    with pytest.raises(HTTPException,match='Security scan'):
        asyncio.run(upload_statement_evidence(bank.id,str(AT),False,UploadFile(filename='statement.csv',file=BytesIO(b'Date,Amount\n2026-01-31,100\n')),user,db))
    assert list(db.scalars(select(BankStatementEvidence.id)))==before_evidence
    item=retain(db,user,bank.id,AT,'statement.csv',b'Date,Amount\n2026-01-31,100\n')['evidence']
    user.is_active=False
    for action in (lambda:list_statement_evidence(bank.id,user,db),lambda:download_statement_evidence(uuid.UUID(item['id']),user,db),lambda:retain(db,user,bank.id,AT,'statement.csv',b'CSV')):
        with pytest.raises(HTTPException) as exc:action()
        assert exc.value.status_code==403


def matching_setup():
    from app.reconciliation_matching import workspace
    db,user,matter,bank,account,imp,line,leg=setup()
    line.statement_date=JAN.date();db.flush()
    return db,user,matter,bank,account,imp,line,leg


def exact_payload(plan,bank,at=AT):
    from app.schemas.three_way import ExactMatchesIn
    return ExactMatchesIn(bank_id=bank.id,as_of=at,import_ids=[i['id'] for i in plan['imports']],token=plan['token'],
        matches=[dict(line_id=l['id'],pair_id=l['exact_pair_id'],expected_version=l['version']) for l in plan['lines'] if l['exact_pair_id']])


def test_exact_matching_proposes_without_mutation_and_confirms_with_existing_audit():
    from app.reconciliation_matching import workspace, confirm_exact
    from app.models import AuditEvent
    db,user,_,bank,_,imp,line,leg=matching_setup()
    plan=workspace(db,user,bank.id,AT,[imp.id])
    assert plan['totals']['exact']==1 and plan['lines'][0]['exact_pair_id']==str(leg.pair_id)
    assert line.matched_pair_id is None
    payload=exact_payload(plan,bank)
    assert confirm_exact(db,user,payload)=={'confirmed':1}
    db.commit();assert line.matched_pair_id==leg.pair_id
    assert list(db.scalars(select(AuditEvent).where(AuditEvent.action=='bank.statement.match',AuditEvent.entity_id==str(line.id))))
    with pytest.raises(HTTPException,match='changed'):confirm_exact(db,user,payload)
    assert workspace(db,user,bank.id,AT,[imp.id])['totals']['matched']==1


@pytest.mark.parametrize('ambiguity',['ledger','other_import','ignored','reference','legacy','bank_evidence'])
def test_exact_matching_does_not_hide_ambiguity_or_infer_historical_classification(ambiguity):
    from app.reconciliation_matching import workspace
    from app.models import BankStatementImport
    db,user,_,bank,account,imp,line,leg=matching_setup()
    if ambiguity=='ledger':
        extra=new_leg(db,account,bank,user,10000,JAN);evidence(extra)
    elif ambiguity in ('other_import','ignored'):
        other=BankStatementImport(firm_bank_account_id=bank.id,line_count=1);db.add(other);db.flush()
        extra=new_line(db,other,10000,JAN.date());extra.ignored=ambiguity=='ignored'
    elif ambiguity=='reference':
        line.reference='DIFFERENT-BANK-REFERENCE';leg.reference='EXPECTED-PAYMENT'
    elif ambiguity in ('legacy','bank_evidence'):
        # Simulate legacy/incomplete evidence in memory; PostgreSQL correctly forbids persisting this corruption.
        leg.accounting_classification=None if ambiguity=='legacy' else leg.accounting_classification
        if ambiguity=='bank_evidence':leg.bank_evidence_amount_pence=9000
        with db.no_autoflush:
            plan=workspace(db,user,bank.id,AT,[imp.id])
            assert plan['totals']['exact']==0
        db.rollback();return
    db.flush();plan=workspace(db,user,bank.id,AT,[imp.id])
    assert plan['totals']['exact']==0
    assert line.matched_pair_id is None


def test_matching_uses_all_rows_and_competitors_outside_selected_statements():
    from app.reconciliation_matching import workspace
    from app.models import BankStatementImport
    db,user,_,bank,_,imp,line,_=matching_setup()
    for n in range(505):new_line(db,imp,20000+n,JAN.date())
    plan=workspace(db,user,bank.id,AT,[imp.id]);assert plan['totals']['total']==506 and plan['totals']['exact']==1
    other=BankStatementImport(firm_bank_account_id=bank.id,line_count=1);db.add(other);db.flush();new_line(db,other,10000,JAN.date())
    assert workspace(db,user,bank.id,AT,[imp.id])['totals']['exact']==0


def test_exact_batch_is_atomic_and_stale_preview_is_rejected(monkeypatch):
    from app.reconciliation_matching import workspace, confirm_exact
    from app import bank_matching_service
    db,user,_,bank,account,imp,line,_=matching_setup()
    leg2=new_leg(db,account,bank,user,20000,JAN);evidence(leg2);line2=new_line(db,imp,20000,JAN.date());db.commit()
    plan=workspace(db,user,bank.id,AT,[imp.id]);assert plan['totals']['exact']==2
    payload=exact_payload(plan,bank)
    original=bank_matching_service.match_line;calls=[]
    def fail_second(*args,**kwargs):
        calls.append(kwargs['line_id'])
        if len(calls)==2:raise HTTPException(409,'Simulated period lock')
        return original(*args,**kwargs)
    monkeypatch.setattr(bank_matching_service,'match_line',fail_second)
    with pytest.raises(HTTPException,match='period lock'):confirm_exact(db,user,payload)
    db.expire_all();assert line.matched_pair_id is None and line2.matched_pair_id is None
    monkeypatch.setattr(bank_matching_service,'match_line',original)
    line2.version+=1;db.flush()
    with pytest.raises(HTTPException,match='changed'):confirm_exact(db,user,payload)
    assert line.matched_pair_id is None


def test_matching_cutoff_bank_selection_and_permissions_are_enforced():
    from app.reconciliation_matching import workspace
    db,user,_,bank,_,imp,line,_=matching_setup()
    plan=workspace(db,user,bank.id,BEFORE,[imp.id])
    assert not plan['postings'] and plan['lines'][0]['status']=='after_date'
    other=FirmBankAccount(name='Other bank',account_kind='client');db.add(other);db.flush()
    with pytest.raises(HTTPException,match='this bank'):workspace(db,user,other.id,AT,[imp.id])
    user.is_active=False
    with pytest.raises(HTTPException) as exc:workspace(db,user,bank.id,AT,[imp.id])
    assert exc.value.status_code==403


def test_report_preserves_selected_statement_scope_without_filtering_financial_totals():
    from app.reconciliation_matching import workspace
    from app.models import BankStatementImport, BankReconciliation
    db,user,_,bank,_,imp,line,leg=matching_setup();match(db,user,line,leg)
    other=BankStatementImport(firm_bank_account_id=bank.id,line_count=1);db.add(other);db.flush();new_line(db,other,2500,JAN.date())
    saved=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=12500,reference='Whole account statement',statement_import_ids=[imp.id]),user,db)
    assert saved['report']['selected_statement_imports'][0]['id']==str(imp.id)
    assert saved['report']['bank_to_cashbook_difference_pence']==2500
    assert len(saved['report']['unmatched'])==1
    row=db.get(BankReconciliation,uuid.UUID(saved['id']))
    with pytest.raises(HTTPException):approve_bank_reconciliation(db,actor=user,row=row,expected_version=row.version)


def test_accounts_only_staff_can_use_single_workflow_matching_without_report_access():
    from app.reconciliation_matching import workspace, confirm_exact, statement_imports
    from app.models import UserPermissionCategory, UserRole
    from tests.ledger_test_helpers import add_user
    db,user,_,bank,_,imp,line,leg=matching_setup()
    category=UserPermissionCategory(name=f'Matching only {uuid.uuid4()}',perm_approve_payments=True,
        perm_reports=False,perm_fee_earner=False,perm_admin=False)
    db.add(category);db.flush()
    cashier=add_user(db,role=UserRole.user,permission_category_id=category.id)
    assert statement_imports(db,cashier,bank.id)[0]['id']==str(imp.id)
    plan=workspace(db,cashier,bank.id,AT,[imp.id])
    assert plan['totals']['exact']==1
    assert confirm_exact(db,cashier,exact_payload(plan,bank))['confirmed']==1
    assert line.matched_pair_id==leg.pair_id
    with pytest.raises(HTTPException,match='permission to run reports'):
        report(db,cashier,bank)


def test_report_register_lists_all_formats_banks_and_drafts_beyond_recent_history_limit():
    from datetime import timedelta
    from app.models import BankReconciliation, ClientAccountReconciliation
    from app.routers.three_way import report_register, stored_report
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    current=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Statement'),user,db)
    for i in range(55):
        db.add(BankReconciliation(firm_bank_account_id=bank.id,period_end_date=BEFORE-timedelta(days=i+1),
            statement_balance_pence=123,ledger_total_pence=123,prepared_by_user_id=user.id,notes='Original bank draft'))
    firm=ClientAccountReconciliation(period_end_date=BEFORE,ledger_client_total_pence=200,ledger_office_total_pence=300,
        bank_statement_balance_pence=200,difference_pence=0,prepared_by_user_id=user.id,notes='Original firm draft')
    db.add(firm);db.commit()
    rows=report_register(user,db)
    assert len(rows)==57
    assert rows[0]['id']==current['id'] and rows[0]['format']=='three_way_v1'
    assert all(row['status']=='draft' for row in rows)
    assert {row['format'] for row in rows}=={'three_way_v1','legacy_bank_reconciliation','legacy_firm_reconciliation'}
    assert next(r for r in rows if r['source']=='firm')['id']==str(firm.id)
    assert all('report' not in row for row in rows)
    assert stored_report(uuid.UUID(current['id']),user,db)['report']==current['report']
    original=next(r for r in rows if r['format']=='legacy_bank_reconciliation')
    detail=stored_report(uuid.UUID(original['id']),user,db)
    assert detail['report'] is None and detail['balances']['statement_balance_pence']==123
    assert detail['notes']=='Original bank draft'


def test_report_register_keeps_approved_evidence_unchanged_and_enforces_permissions():
    from app.models import BankReconciliation, UserPermissionCategory, UserRole
    from app.routers.three_way import report_register, stored_report
    from app.financial_report_snapshots import latest_snapshot
    from tests.ledger_test_helpers import add_user
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    saved=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Statement'),user,db)
    row=db.get(BankReconciliation,uuid.UUID(saved['id']))
    approve_bank_reconciliation(db,actor=user,row=row,expected_version=0);db.commit()
    archive=bytes(latest_snapshot(db,'bank',row.id).archive_bytes);original=row.three_way_json
    assert report_register(user,db)[0]['status']=='approved'
    assert stored_report(row.id,user,db)['report']==json.loads(original)
    assert bytes(latest_snapshot(db,'bank',row.id).archive_bytes)==archive and row.three_way_json==original
    category=UserPermissionCategory(name=f'Register banking only {uuid.uuid4()}',perm_approve_payments=True,perm_reports=False,perm_fee_earner=False,perm_admin=False)
    db.add(category);db.flush();cashier=add_user(db,role=UserRole.user,permission_category_id=category.id)
    for action in (lambda:report_register(cashier,db),lambda:stored_report(row.id,cashier,db)):
        with pytest.raises(HTTPException) as error:action()
        assert error.value.status_code==403
    with pytest.raises(HTTPException) as missing:stored_report(uuid.uuid4(),user,db)
    assert missing.value.status_code==404


def multi_bank_matching_fixture():
    from app.models import BankStatementImport
    from app.reconciliation_matching import workspace
    db,user,_,bank,account,imp,line,leg=matching_setup()
    other=FirmBankAccount(name='Second matching bank',account_kind='client');db.add(other);db.flush()
    opening(db,user,other)
    second_import=BankStatementImport(firm_bank_account_id=other.id,line_count=1);db.add(second_import);db.flush()
    second_leg=new_leg(db,account,other,user,10000,JAN);evidence(second_leg)
    second_line=new_line(db,second_import,10000,JAN.date());db.commit()
    pairs=[(bank,line,leg),(other,second_line,second_leg)]
    payloads=[]
    for b,_,_ in pairs:
        plan=workspace(db,user,b.id,AT,[],all_imports=True)
        payload=exact_payload(plan,b);payload.all_imports=True;payload.import_ids=[];payloads.append(payload)
    return db,user,pairs,sorted(payloads,key=lambda item:str(item.bank_id))


def test_multiple_banks_confirm_independent_one_to_one_matches_atomically():
    from app.reconciliation_matching import confirm_exact_accounts
    from app.models import AuditEvent
    db,user,pairs,payloads=multi_bank_matching_fixture()
    assert confirm_exact_accounts(db,user,payloads)=={'confirmed':2}
    db.commit()
    for _,line,leg in pairs:assert line.matched_pair_id==leg.pair_id
    assert len(list(db.scalars(select(AuditEvent).where(AuditEvent.action=='bank.statement.match'))))==2


def test_multiple_bank_confirmation_rolls_back_earlier_bank_on_stale_later_bank():
    from app.reconciliation_matching import confirm_exact_accounts
    from app.models import AuditEvent
    db,user,pairs,payloads=multi_bank_matching_fixture();payloads[-1].token='0'*64
    with pytest.raises(HTTPException,match='changed'):confirm_exact_accounts(db,user,payloads)
    db.expire_all()
    for _,line,_ in pairs:assert line.matched_pair_id is None
    assert not list(db.scalars(select(AuditEvent).where(AuditEvent.action=='bank.statement.match')))


def test_multiple_bank_confirmation_rejects_duplicate_accounts_and_cross_bank_pairs():
    from app.reconciliation_matching import confirm_exact_accounts
    db,user,pairs,payloads=multi_bank_matching_fixture()
    with pytest.raises(HTTPException,match='only once'):confirm_exact_accounts(db,user,[payloads[0],payloads[0]])
    payloads[0].matches[0].pair_id=payloads[1].matches[0].pair_id
    with pytest.raises(HTTPException,match='no longer an exact match'):confirm_exact_accounts(db,user,payloads)
    for _,line,_ in pairs:assert line.matched_pair_id is None


def test_account_matching_includes_all_imports_and_derives_historical_period_without_hiding_evidence():
    from datetime import timedelta
    from app.models import BankStatementImport, BankReconciliation
    from app.reconciliation_matching import workspace
    db,user,_,bank,_,imp,line,leg=matching_setup()
    assert workspace(db,user,bank.id,AT,[imp.id])['period_start']=='2026-01-01'
    match(db,user,line,leg)
    saved=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=JAN.date(),statement_balance_pence=10000,reference='Prior closing statement'),user,db)
    record=db.get(BankReconciliation,uuid.UUID(saved['id']));approve_bank_reconciliation(db,actor=user,row=record,expected_version=record.version);db.commit()
    extra=BankStatementImport(firm_bank_account_id=bank.id,line_count=2);db.add(extra);db.flush()
    current=new_line(db,extra,2500,JAN.date()+timedelta(days=1));future=new_line(db,extra,5000,AT+timedelta(days=1));db.flush()
    plan=workspace(db,user,bank.id,AT,[],all_imports=True)
    assert plan['period_start']=='2026-01-16' and plan['period_end']==str(AT)
    assert {r['id'] for r in plan['lines']}=={str(line.id),str(current.id),str(future.id)}
    assert next(r for r in plan['lines'] if r['id']==str(future.id))['status']=='after_date'
    assert len(workspace(db,user,bank.id,AT,[imp.id])['lines'])==1
    # The list's default date window never removes unexplained items from the formal calculation.
    assert report(db,user,bank,balance=12500)['bank_to_cashbook_difference_pence']==2500


def approved_previous(db, user, bank, balance=10000, timing=None):
    from app.models import BankReconciliation
    saved = save(ReportIn(firm_bank_account_id=bank.id, period_end_date=AT,
        statement_balance_pence=balance, reference='Prior approved statement', timing=timing or {}), user, db)
    row = db.get(BankReconciliation, uuid.UUID(saved['id']))
    approve_bank_reconciliation(db, actor=user, row=row, expected_version=row.version)
    db.commit()
    return row


def test_continuity_rolls_forward_from_approved_report_without_rebasing_cashbook():
    from datetime import timedelta
    db,user,_,bank,account,imp,line,leg=setup();match(db,user,line,leg)
    previous=approved_previous(db,user,bank);original=previous.three_way_json
    later=AT+timedelta(days=1)
    extra=new_leg(db,account,bank,user,2500,datetime(2026,2,1,tzinfo=timezone.utc));evidence(extra)
    new=new_line(db,imp,2500,later);match(db,user,new,extra)
    current=report(db,user,bank,balance=12500,at=later)
    assert current['issues']==[]
    assert current['continuity']['id']==str(previous.id)
    assert current['continuity']['version']==previous.version
    assert current['continuity']['cashbook_balance_pence']==10000
    assert current['continuity']['period_movement_pence']==2500
    assert current['continuity']['roll_forward_difference_pence']==0
    assert current['cashbook_balance_pence']==12500
    assert current['opening']['date']==str(BEFORE)
    assert previous.three_way_json==original
    assert report(db,user,bank,at=AT)['continuity'] is None


def test_review_context_carries_only_approved_items_still_outstanding():
    from datetime import timedelta
    from app.routers.three_way import review_context
    db,user,_,bank,_,imp,line,leg=setup();db.delete(line);db.flush()
    previous=approved_previous(db,user,bank,balance=0,timing={str(leg.pair_id):'Deposit clears next period'})
    at=AT+timedelta(days=1)
    context=review_context(bank.id,at,user,db)
    assert context['previous']['id']==str(previous.id)
    assert context['carried_timing']=={str(leg.pair_id):'Deposit clears next period'}
    clearing=new_line(db,imp,10000,at);match(db,user,clearing,leg)
    assert review_context(bank.id,at,user,db)['carried_timing']=={}
    # The new statement balance is never inferred from the previous statement.
    assert 'statement_balance_pence' not in context


def test_reopened_predecessor_invalidates_new_approval_and_carry_forward():
    from datetime import timedelta
    from app.models import BankReconciliation
    from app.routers.three_way import review_context
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    previous=approved_previous(db,user,bank)
    at=AT+timedelta(days=1)
    saved=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=at,
        statement_balance_pence=10000,reference='Next statement'),user,db)
    row=db.get(BankReconciliation,uuid.UUID(saved['id']))
    reopen_bank_reconciliation(db,actor=user,row=previous,expected_version=previous.version,reason='Investigate previous period');db.commit()
    context=review_context(bank.id,at,user,db)
    assert context['previous']['status']=='draft'
    assert context['carried_timing']=={}
    assert any('preceding reconciliation' in issue for issue in context['issues'])
    with pytest.raises(HTTPException,match='evidence changed'):
        approve_bank_reconciliation(db,actor=user,row=row,expected_version=row.version)
    assert row.status=='draft'


def test_new_cashbook_presentation_is_chronological_with_running_and_separate_debit_totals():
    from app.reconciliation_presentation import presentation
    db,user,matter,bank,account,_,_,_=setup()
    payment=new_leg(db,account,bank,user,-3000,datetime(2026,1,22,tzinfo=timezone.utc));evidence(payment)
    receipt=new_leg(db,account,bank,user,5000,datetime(2026,1,20,tzinfo=timezone.utc));evidence(receipt);db.flush()
    raw=report(db,user,bank);before=json.dumps(raw,sort_keys=True)
    display=presentation(db,raw)
    assert [x['date'] for x in display['cashbook']]==['2026-01-15','2026-01-20','2026-01-22']
    assert [x['running_balance_pence'] for x in display['cashbook']]==[10000,15000,12000]
    assert display['closing_balance_pence']==raw['cashbook_balance_pence']==12000
    assert display['clients'][0]['client_name']==matter.client_name
    assert json.dumps(raw,sort_keys=True)==before
    # A diagnostic schedule must display debit balances without hiding/netting them.
    raw['clients']=[{**raw['clients'][0],'balance_pence':-200}]
    display=presentation(db,raw)
    assert display['credit_total_pence']==0 and display['debit_total_pence']==200
    assert display['debit_clients'][0]['balance_pence']==-200


def test_reference_only_approval_is_rejected_but_retained_pdf_can_support_an_empty_period():
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    row=save_report(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Typed reference'),user,db)
    from app.models import BankReconciliation
    record=db.get(BankReconciliation,uuid.UUID(row['id']))
    with pytest.raises(HTTPException,match='original bank statement'):
        approve_bank_reconciliation(db,actor=user,row=record,expected_version=record.version)
    assert record.status=='draft'
    # An attached PDF is valid evidence even without any selected import IDs.
    result=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Retained original',expected_version=record.version),user,db)
    approve_bank_reconciliation(db,actor=user,row=record,expected_version=result['version']);db.commit()
    from app.financial_report_snapshots import latest_snapshot,verify_snapshot
    snapshot=latest_snapshot(db,'bank',record.id)
    assert verify_snapshot(snapshot)['renderer_version']==4
    assert b'Running balance' in __import__('zipfile').ZipFile(__import__('io').BytesIO(snapshot.archive_bytes)).read('report.html')
    empty=FirmBankAccount(name='Empty account',account_kind='client');db.add(empty);db.flush();opening(db,user,empty);db.commit()
    zero=save(ReportIn(firm_bank_account_id=empty.id,period_end_date=AT,statement_balance_pence=0,reference='Zero-activity bank original'),user,db)
    zero_record=db.get(BankReconciliation,uuid.UUID(zero['id']))
    approve_bank_reconciliation(db,actor=user,row=zero_record,expected_version=zero_record.version)
    assert zero_record.status=='approved'


def test_reconciliation_nomination_is_required_even_for_an_administrator():
    from app.models import UserPermissionCategory
    from app.permission_checks import user_may_approve_reconciliations
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    result=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Original'),user,db)
    from app.models import BankReconciliation
    record=db.get(BankReconciliation,uuid.UUID(result['id']))
    category=db.get(UserPermissionCategory,user.permission_category_id);category.perm_approve_reconciliations=False;db.commit()
    assert not user_may_approve_reconciliations(user,db)
    with pytest.raises(HTTPException,match='nominated'):
        approve_bank_reconciliation(db,actor=user,row=record,expected_version=record.version)
    assert record.status=='draft'
    category.perm_approve_reconciliations=True;db.commit()
    approve_bank_reconciliation(db,actor=user,row=record,expected_version=record.version);db.commit()


def test_saved_preparation_resumes_inputs_and_cannot_bypass_calculation_or_versions():
    from app.schemas.three_way import PreparationIn
    from app.reconciliation_preparation import save_preparation
    from app.routers.three_way import output,report_register
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    payload=PreparationIn(firm_bank_account_id=bank.id,period_end_date=AT,balance='not finished',notes='Durable note')
    row=save_preparation(db,user,payload);db.commit()
    assert output(db,row)['preparation']['balance']=='not finished'
    assert output(db,row)['report'] is None
    assert report_register(user,db)[0]['format']=='three_way_v1'
    with pytest.raises(HTTPException,match='Complete Review'):
        approve_bank_reconciliation(db,actor=user,row=row,expected_version=0)
    with pytest.raises(HTTPException,match='changed'):
        save_preparation(db,user,payload)
    payload=payload.model_copy(update={'expected_version':0,'balance':'100'})
    save_preparation(db,user,payload);db.commit();assert row.version==1
    result=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Original',expected_version=1),user,db)
    assert row.preparation_json is None
    approve_bank_reconciliation(db,actor=user,row=row,expected_version=result['version']);db.commit()
    with pytest.raises(HTTPException):save_preparation(db,user,payload.model_copy(update={'expected_version':row.version}))


def test_coverage_lists_unreconciled_and_inactive_accounts_and_uses_cutoff_for_due_date():
    from app.reconciliation_preparation import coverage
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    other=FirmBankAccount(name='Never reconciled',account_kind='client',is_active=True);db.add(other);db.commit()
    saved=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Original'),user,db)
    from app.models import BankReconciliation
    row=db.get(BankReconciliation,uuid.UUID(saved['id']));approve_bank_reconciliation(db,actor=user,row=row,expected_version=row.version);db.commit()
    result=coverage(db,user,date(2026,3,8));by_id={item['bank_id']:item for item in result['accounts']}
    assert by_id[str(bank.id)]['state']=='overdue' and by_id[str(bank.id)]['next_due']=='2026-03-07'
    assert by_id[str(bank.id)]['active'] is False
    assert by_id[str(other.id)]['state']=='never_reconciled'
    assert coverage(db,user,date(2026,3,7))['accounts'][0]['state'] in ('due_soon','never_reconciled')


def test_older_approved_presentation_and_archive_remain_unchanged_in_new_chain():
    from app.models import BankReconciliation
    from app.financial_report_snapshots import latest_snapshot,verify_snapshot
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    saved=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Original'),user,db)
    row=db.get(BankReconciliation,uuid.UUID(saved['id']))
    old=json.loads(row.three_way_json);old.pop('presentation');row.three_way_json=svc.encoded(old);db.commit()
    approve_bank_reconciliation(db,actor=user,row=row,expected_version=row.version);db.commit()
    snapshot=latest_snapshot(db,'bank',row.id);archive=bytes(snapshot.archive_bytes);old_json=row.three_way_json
    assert verify_snapshot(snapshot)['renderer_version']==3
    next_row=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=date(2026,2,28),statement_balance_pence=10000,reference='Next retained original'),user,db)
    next_record=db.get(BankReconciliation,uuid.UUID(next_row['id']));approve_bank_reconciliation(db,actor=user,row=next_record,expected_version=next_record.version);db.commit()
    assert bytes(snapshot.archive_bytes)==archive and row.three_way_json==old_json
    assert next_row['report']['continuity']['id']==str(row.id)


def test_unfinished_predecessor_blocks_a_later_reconciliation():
    from app.schemas.three_way import PreparationIn
    from app.reconciliation_preparation import save_preparation
    db,user,_,bank,_,_,_,_=setup()
    save_preparation(db,user,PreparationIn(firm_bank_account_id=bank.id,period_end_date=AT));db.commit()
    later=report(db,user,bank,at=date(2026,2,28))
    assert any('unfinished draft' in issue for issue in later['issues'])


def test_reconciliation_nomination_changes_are_audited():
    from app.models import UserPermissionCategory,AuditEvent
    from app.routers.admin_permission_categories import patch_category
    from app.schemas.auth import UserPermissionCategoryPatch
    from app.auth_principal import AuthPrincipal
    db,user,_,_,_,_,_,_=setup()
    category=db.get(UserPermissionCategory,user.permission_category_id)
    patch_category(category.id,UserPermissionCategoryPatch(perm_approve_reconciliations=False),AuthPrincipal(False,user),db)
    event=db.scalar(select(AuditEvent).where(AuditEvent.action=='permission_category.update'))
    assert event is not None and category.perm_approve_reconciliations is False


def test_future_cutoff_cannot_close_current_period_or_create_approval(monkeypatch):
    from datetime import timedelta
    from app import accounting_dates
    from app.models import BankReconciliation, FinancialReportSnapshot
    from app.bank_integrity import require_open_period
    monkeypatch.setattr(accounting_dates, 'accounting_today', lambda: AT)
    db,user,_,bank,_,_,line,leg=setup()
    match(db,user,line,leg)
    saved=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT+timedelta(days=1),statement_balance_pence=10000,reference='Future statement'),user,db)
    row=db.get(BankReconciliation,uuid.UUID(saved['id']))
    version=row.version
    with pytest.raises(HTTPException,match='future reconciliation date'):
        approve_bank_reconciliation(db,actor=user,row=row,expected_version=version)
    assert row.status=='draft' and row.version==version and row.approved_at is None
    assert not list(db.scalars(select(FinancialReportSnapshot)))
    require_open_period(db,bank.id,AT)
    # The same cutoff becomes eligible on its actual day; no arbitrary delay.
    monkeypatch.setattr(accounting_dates,'accounting_today',lambda:AT+timedelta(days=1))
    approve_bank_reconciliation(db,actor=user,row=row,expected_version=version);db.commit()
    assert row.status=='approved'
    from app.reconciliation_preparation import coverage
    original=row.three_way_json
    archives=list(db.scalars(select(FinancialReportSnapshot.id)))
    item=next(item for item in coverage(db,user,AT)['accounts'] if item['bank_id']==str(bank.id))
    assert item['state']=='future_approval' and item['next_due'] is None
    assert row.three_way_json==original
    assert len(list(db.scalars(select(FinancialReportSnapshot))))==len(archives)


def test_opening_summary_uses_verified_amounts_and_migration_items():
    from app.routers.three_way import opening_candidates
    db,user,_,bank,account,_,line,receipt=setup()
    db.delete(line)
    payment=new_leg(db,account,bank,user,-3000,JAN);evidence(payment);db.flush()
    previous=svc.latest_opening(db,bank.id)
    opening(db,user,bank,at=AT,cash=7000,statement=0,
        outstanding={receipt.pair_id:'Receipt in transit',payment.pair_id:'Cheque pending'},previous=previous.id)
    db.commit()
    # A later posting changes the live schedule, not the verified opening evidence.
    later=new_leg(db,account,bank,user,5000,datetime(2026,2,1,tzinfo=timezone.utc));evidence(later);db.commit()
    result=opening_candidates(bank.id,'2026-02-02',user,db)['previous']
    assert result['statement_balance_pence']==0
    assert result['cashbook_balance_pence']==result['client_ledger_total_pence']==result['adjusted_bank_balance_pence']==7000
    assert result['outstanding_receipts_pence']==10000 and result['outstanding_payments_pence']==3000


def test_accounts_setup_recognises_existing_openings_and_keeps_inactive_history():
    from app.accounts_workspace import setup_status
    db,user,_,bank,_,_,_,_=setup()
    bank.is_active=True;db.flush()
    status=setup_status(db,user)
    assert not status['needs_setup']
    assert status['banks'][0]['state']=='ready'
    assert status['can_manage'] and status['can_verify']
    added=FirmBankAccount(name='New client bank',account_kind='client',is_active=True)
    office=FirmBankAccount(name='Office bank',account_kind='office',is_active=True)
    db.add_all([added,office]);db.flush()
    status=setup_status(db,user)
    assert status['needs_setup']
    assert next(b for b in status['banks'] if b['id']==str(office.id))['state']=='not_required'
    added.is_active=False;db.flush()
    status=setup_status(db,user)
    assert not status['needs_setup']
    assert any(b['id']==str(added.id) and not b['active'] for b in status['banks'])


def test_accounts_setup_preserves_legacy_approval_without_resetting_bank():
    from app.accounts_workspace import setup_status,document_rows
    from app.models import BankReconciliation
    db,user,_,bank,_,_,_,_=setup()
    added=FirmBankAccount(name='Historic client bank',account_kind='client',is_active=True)
    db.add(added);db.flush()
    row=BankReconciliation(firm_bank_account_id=added.id,period_end_date=AT,statement_balance_pence=0,status='approved',prepared_by_user_id=user.id,approved_by_user_id=user.id)
    db.add(row);db.commit()
    assert next(b for b in setup_status(db,user)['banks'] if b['id']==str(added.id))['state']=='needs_opening'
    assert setup_status(db,user)['needs_setup']
    assert not setup_status(db,user)['initial_setup_required']
    assert any(r['kind']=='record' and r['status']=='approved' for r in document_rows(db,user,added.id))
    assert row.three_way_json is None


def test_opening_requires_matching_retained_original_without_changing_balances():
    from app.models import BankOpeningBalance,BankStatementEvidence
    from app.statement_evidence_service import retain
    db,user,_,bank,_,_,_,_=setup();db.commit()
    before=list(db.scalars(select(BankOpeningBalance.id)))
    original=db.get(BankOpeningBalance,before[0])
    payload=OpeningIn(firm_bank_account_id=bank.id,as_of=BEFORE,cashbook_balance_pence=0,
        statement_balance_pence=0,reference='Confirmed original',reason='Correct opening evidence',previous_id=original.id)
    with pytest.raises(HTTPException,match='Attach the bank statement'):
        svc.verify_opening(db,user,payload)
    other=FirmBankAccount(name='Other bank',account_kind='client');db.add(other);db.flush()
    item=retain(db,user,other.id,BEFORE,'other.csv',b'Date,Amount\n2025-12-31,0\n')['evidence']
    with pytest.raises(HTTPException,match='selected bank'):
        svc.verify_opening(db,user,payload.model_copy(update={'evidence_ids':[uuid.UUID(item['id'])]}))
    assert list(db.scalars(select(BankOpeningBalance.id)))==before
    attached=db.scalar(select(BankStatementEvidence).where(BankStatementEvidence.firm_bank_account_id==bank.id))
    corrected=svc.verify_opening(db,user,payload.model_copy(update={'evidence_ids':[attached.id]}));db.commit()
    assert corrected.previous_id==original.id
    assert json.loads(corrected.evidence_json)['statement_evidence'][0]['id']==str(attached.id)
    assert original.cashbook_balance_pence==0


def test_account_documents_retain_draft_approval_reopening_and_originals():
    from app.models import AccountReconciliationDocument,BankReconciliation,BankStatementEvidence
    from app.accounts_workspace import document_rows,document_content
    from app.routers.accounts_workspace import documents
    db,user,_,bank,_,_,line,leg=setup();match(db,user,line,leg)
    saved=save(ReportIn(firm_bank_account_id=bank.id,period_end_date=AT,statement_balance_pence=10000,reference='Statement'),user,db)
    row=db.get(BankReconciliation,uuid.UUID(saved['id']))
    draft=db.scalar(select(AccountReconciliationDocument).where(AccountReconciliationDocument.source_id==row.id))
    original=draft.record_json
    approve_bank_reconciliation(db,actor=user,row=row,expected_version=row.version);db.commit()
    reopen_bank_reconciliation(db,actor=user,row=row,expected_version=row.version,reason='Review only');db.commit()
    versions=list(db.scalars(select(AccountReconciliationDocument).where(AccountReconciliationDocument.source_id==row.id)))
    assert len(versions)>=3
    assert draft.record_json==original and json.loads(original)['status']=='draft'
    for version in versions:
        content,kind,_=document_content(db,user,f'record:{version.id}')
        assert kind=='application/json' and content.decode()==version.record_json
    records=document_rows(db,user,bank.id)
    assert {'statement','opening','record','approval','missing_original'}<={r['kind'] for r in records}
    result=documents(bank_id=bank.id,q='',kind='record',date_from='',date_to='',offset=0,limit=50,user=user,db=db)
    assert result['total']==len(versions)
    for record in records:
        if record['download']:assert document_content(db,user,record['id'])[0]
    with pytest.raises(ValueError,match='immutable'):
        with db.begin_nested():draft.status='changed';db.flush()
    retained=db.scalar(select(BankStatementEvidence))
    with pytest.raises(ValueError,match='immutable'):
        with db.begin_nested():db.delete(retained);db.flush()


def test_account_documents_require_reports_and_preserve_imported_original_bytes():
    from app.models import BankStatementEvidence,UserPermissionCategory
    from app.accounts_workspace import document_rows,document_content,setup_status
    db,user,_,bank,_,_,_,_=setup()
    raw=b'Date,Description,Amount\n2026-01-31,New import,12.34\n'
    import_statement(db,firm_bank_account_id=bank.id,filename='original.csv',content=raw,actor=user);db.commit()
    item=db.scalar(select(BankStatementEvidence).where(BankStatementEvidence.filename=='original.csv'))
    assert document_content(db,user,f'statement:{item.id}')[0]==raw
    category=db.get(UserPermissionCategory,user.permission_category_id)
    user.role='user';category.perm_admin=False;category.perm_approve_payments=True;category.perm_reports=False;db.flush()
    assert not setup_status(db,user)['can_manage']
    assert document_rows(db,user)==[]
    with pytest.raises(HTTPException) as error:document_content(db,user,f'statement:{item.id}')
    assert error.value.status_code==403
