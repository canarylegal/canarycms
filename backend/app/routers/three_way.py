"""Formal reports and verified opening evidence; matching reuses the banking controls."""
import json
import uuid
from datetime import date, datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, Query
from sqlalchemy.orm import Session
from sqlalchemy import select
from app.db import get_db
from app.deps import get_current_user
from app.models import BankReconciliation, User, LedgerEntry, LedgerAccount, Case
from app.schemas.three_way import OpeningIn, ReportIn, PreparationIn
from app import three_way_service as service
from app import bank_recon_service as recon
from app.schemas.bank import BankVersionIn, BankCorrectionIn
from app.financial_snapshot_capture import render_bank_html, capture_data
from fastapi.responses import Response

router = APIRouter(prefix='/reports/three-way', tags=['three-way-reconciliation'])


def output(db, row):
    from app.reconciliation_service import _user_label
    return dict(id=str(row.id), version=row.version, status=row.status,
        bank_id=str(row.firm_bank_account_id), date=str(row.period_end_date), notes=row.notes,
        prepared_by=_user_label(db, row.prepared_by_user_id), prepared_at=row.prepared_at,
        approved_by=_user_label(db, row.approved_by_user_id), approved_at=row.approved_at,
        report=json.loads(row.three_way_json) if row.three_way_json else None,
        preparation=json.loads(row.preparation_json) if row.preparation_json else None,
        balances=dict(statement_balance_pence=row.statement_balance_pence, ledger_total_pence=row.ledger_total_pence,
            unpresented_total_pence=row.unpresented_total_pence, unmatched_statement_total_pence=row.unmatched_statement_total_pence,
            difference_pence=row.difference_pence),
        format='three_way_v1' if row.three_way_json or row.preparation_json else 'legacy_bank_reconciliation')


def get_row(db, identity):
    row = db.get(BankReconciliation, identity)
    if row is None:
        raise HTTPException(404, 'Reconciliation not found')
    return row


def authorised(db, row, user):
    service.authorise_report(db, row, user)


@router.get('')
def history(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    service.require_three_way_access(user, db)
    result = []
    for row in recon.list_bank_reconciliations(db):
        authorised(db, row, user)
        result.append(output(db, row))
    return result


@router.get('/register')
def report_register(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """All stored reports, with lightweight metadata and existing access checks."""
    from app.models import ClientAccountReconciliation, FirmBankAccount
    from app.reconciliation_service import _user_label
    service.require_three_way_access(user, db)
    banks = {row.id: row.name for row in db.scalars(select(FirmBankAccount))}
    result = []
    # The old recent-history endpoints stop at 48 records. The register must include older reports.
    for row in db.scalars(select(BankReconciliation)):
        authorised(db, row, user)
        result.append(dict(id=str(row.id), source='bank', bank_id=str(row.firm_bank_account_id),
            bank_name=banks[row.firm_bank_account_id], date=str(row.period_end_date), status=row.status,
            format='three_way_v1' if row.three_way_json or row.preparation_json else 'legacy_bank_reconciliation',
            prepared_by=_user_label(db, row.prepared_by_user_id), prepared_at=row.prepared_at,
            approved_by=_user_label(db, row.approved_by_user_id), approved_at=row.approved_at))
    for row in db.scalars(select(ClientAccountReconciliation)):
        result.append(dict(id=str(row.id), source='firm', bank_id=None, bank_name='All client bank accounts',
            date=str(row.period_end_date), status=row.status.value, format='legacy_firm_reconciliation',
            prepared_by=_user_label(db, row.prepared_by_user_id), prepared_at=row.prepared_at,
            approved_by=_user_label(db, row.approved_by_user_id), approved_at=row.approved_at))
    return sorted(result, key=lambda r: (r['date'], str(r['prepared_at']), r['source'], r['id']), reverse=True)


@router.get('/coverage')
def reconciliation_coverage(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    from app.reconciliation_preparation import coverage
    return coverage(db, user)


@router.post('/preparations')
def save_progress(payload: 'PreparationIn', user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    from app.reconciliation_preparation import save_preparation
    row = save_preparation(db, user, payload)
    db.commit()
    return output(db, row)


@router.get('/opening-candidates')
def opening_candidates(bank_id: uuid.UUID, as_of: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    from datetime import date
    try:
        at = date.fromisoformat(as_of)
    except ValueError:
        raise HTTPException(422, 'Invalid opening date')
    service.require_three_way_access(user, db)
    clients, unallocated = service.schedule(db, bank_id, at, user)
    legs = recon.unpresented_client_legs(db, firm_bank_account_id=bank_id, as_of=at)
    from app.deps import require_case_access
    for leg in legs:
        require_case_access(leg['case_id'], user, db)
    previous = service.latest_opening(db, bank_id)
    if previous:
        for item in json.loads(previous.evidence_json).get('clients', []):
            require_case_access(uuid.UUID(item['case_id']), user, db)
    summary = None
    if previous:
        evidence = json.loads(previous.evidence_json)
        amounts = [item['amount_pence'] for item in evidence.get('outstanding', [])]
        summary = dict(date=str(previous.as_of), reference=evidence['reference'],
            statement_balance_pence=previous.statement_balance_pence,
            cashbook_balance_pence=previous.cashbook_balance_pence,
            client_ledger_total_pence=sum(item['balance_pence'] for item in evidence['clients']),
            outstanding_receipts_pence=sum(value for value in amounts if value > 0),
            outstanding_payments_pence=-sum(value for value in amounts if value < 0),
            adjusted_bank_balance_pence=previous.statement_balance_pence + sum(amounts))
    return dict(clients=clients, unallocated=unallocated, outstanding=legs,
                previous_id=str(previous.id) if previous else None, previous=summary)


@router.post('/openings')
def opening(payload: OpeningIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    row = service.verify_opening(db, user, payload)
    db.commit()
    return dict(id=str(row.id), as_of=row.as_of, balance_pence=row.cashbook_balance_pence)


def compute(db, user, payload):
    data = service.calculate(db, user, payload.firm_bank_account_id, payload.period_end_date,
        payload.statement_balance_pence, payload.reference, {str(k): v for k, v in payload.timing.items()})
    if payload.evidence_ids:
        from app.statement_evidence_service import selected_evidence
        data['statement_evidence'] = selected_evidence(db, payload.firm_bank_account_id, payload.evidence_ids)
    if payload.statement_import_ids:
        from app.reconciliation_matching import selected_imports
        data['selected_statement_imports'] = selected_imports(db, user, payload.firm_bank_account_id, payload.statement_import_ids)
    from app.reconciliation_presentation import presentation
    data['presentation'] = presentation(db, data)
    return data



@router.get('/statement-evidence')
def list_statement_evidence(bank_id: uuid.UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    from app.statement_evidence_service import require_access, metadata
    from app.models.bank_evidence import BankStatementEvidence
    from sqlalchemy.orm import defer
    require_access(db, user, bank_id)
    return [metadata(db, row) for row in db.scalars(select(BankStatementEvidence).options(defer(BankStatementEvidence.content)).where(
        BankStatementEvidence.firm_bank_account_id == bank_id).order_by(BankStatementEvidence.uploaded_at.desc()))]


@router.post('/statement-evidence')
async def upload_statement_evidence(
    bank_id: uuid.UUID = Form(...), reconciliation_date: str = Form(...),
    import_transactions: bool = Form(False), file: UploadFile = File(...),
    user: User = Depends(get_current_user), db: Session = Depends(get_db),
):
    from datetime import date
    from app.statement_evidence_service import require_access, retain, MAX_FILE_BYTES
    require_access(db, user, bank_id)
    try:
        at = date.fromisoformat(reconciliation_date)
    except ValueError:
        raise HTTPException(422, 'Choose a valid reconciliation date')
    content = await file.read(MAX_FILE_BYTES + 1)
    if len(content) > MAX_FILE_BYTES or not content:
        raise HTTPException(413, 'Statement files must be non-empty and no larger than 10 MB')
    await file.seek(0)
    from app.upload_scanning import scan_upload_async
    await scan_upload_async(file)
    result = retain(db, user, bank_id, at, file.filename, content, import_transactions)
    db.commit()
    return result


@router.get('/statement-evidence/{identity}/download')
def download_statement_evidence(identity: uuid.UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    from app.statement_evidence_service import require_access, checked_content
    from app.models.bank_evidence import BankStatementEvidence
    from app.download_headers import attachment_content_disposition_headers
    from app.audit import log_event
    row = db.get(BankStatementEvidence, identity)
    if row is None:
        raise HTTPException(404, 'Statement attachment not found')
    require_access(db, user, row.firm_bank_account_id)
    content = checked_content(row)
    log_event(db, actor_user_id=user.id, action='bank.statement.evidence.download', entity_type='bank_statement_evidence',
        entity_id=str(row.id), meta={'bank_id': str(row.firm_bank_account_id), 'sha256': row.sha256})
    db.commit()
    return Response(content, media_type=row.content_type,
        headers={**attachment_content_disposition_headers(row.filename), 'X-Content-Type-Options': 'nosniff'})


@router.get('/review-context')
def review_context(bank_id: uuid.UUID, as_of: date, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    # No financial inputs are inferred from the preceding statement's closing figure.
    current = service.calculate(db, user, bank_id, as_of, 0, '', {})
    row = service.previous_reconciliation(db, user, bank_id, as_of)
    carried = {}
    if row and row.three_way_json and not row.preparation_json and row.status == 'approved' and not any('preceding' in issue or 'roll forward' in issue for issue in current['issues']):
        old = {item['pair_id']: item for item in json.loads(row.three_way_json)['outstanding']}
        for item in current['outstanding']:
            earlier = old.get(item['pair_id'])
            if earlier and earlier['amount_pence'] == item['amount_pence'] and earlier.get('confirmed') and earlier.get('reason', '').strip():
                carried[item['pair_id']] = earlier['reason']
    result = dict(previous=current['continuity'], carried_timing=carried,
        cashbook_balance_pence=current['cashbook_balance_pence'], client_ledger_total_pence=current['client_ledger_total_pence'],
        issues=[issue for issue in current['issues'] if 'preceding' in issue or 'roll forward' in issue])
    # Release calculation locks before the response can trigger another request.
    db.commit()
    return result


@router.post('/preview')
def preview(payload: ReportIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    result = compute(db, user, payload)
    db.commit()
    return result


@router.post('')
def save(payload: ReportIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    data = compute(db, user, payload)
    from app.accounts_readiness import require_accounts_ready
    require_accounts_ready(db, payload.firm_bank_account_id)
    from app.bank_integrity import require_open_period
    require_open_period(db, payload.firm_bank_account_id, payload.period_end_date)
    row = db.scalar(select(BankReconciliation).where(BankReconciliation.firm_bank_account_id == payload.firm_bank_account_id,
            BankReconciliation.period_end_date == payload.period_end_date).with_for_update())
    if row:
        if row.status == 'approved':
            raise HTTPException(409, 'Reopen the approved reconciliation before correcting it')
        if payload.expected_version != row.version:
            raise HTTPException(409, 'Reconciliation changed; open the latest draft before saving')
        row.version += 1
    elif payload.expected_version is not None:
        raise HTTPException(409, 'Reconciliation no longer exists')
    else:
        row = BankReconciliation(firm_bank_account_id=payload.firm_bank_account_id,
            period_end_date=payload.period_end_date, status='draft', version=0)
        db.add(row)
    row.statement_balance_pence = payload.statement_balance_pence
    row.notes = payload.notes
    row.prepared_by_user_id = user.id
    row.prepared_at = datetime.now(timezone.utc)
    row.preparation_json = None
    service.apply_data(row, data)
    db.flush()
    from app.audit import log_event
    log_event(db, actor_user_id=user.id, action='bank.three_way.prepare', entity_type='bank_reconciliation',
              entity_id=str(row.id), meta={'version': row.version, 'report': data, 'notes': row.notes})
    db.commit()
    return output(db, row)



@router.post('/{identity}/approve')
def approve(identity: uuid.UUID, payload: BankVersionIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    row = get_row(db, identity)
    authorised(db, row, user)
    if not row.three_way_json:
        raise HTTPException(409, 'Legacy report is not a three-way reconciliation; prepare a new draft after reopening')
    recon.approve_bank_reconciliation(db, actor=user, row=row, expected_version=payload.expected_version)
    db.commit()
    return output(db, row)


@router.post('/{identity}/reopen')
def reopen(identity: uuid.UUID, payload: BankCorrectionIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    row = get_row(db, identity)
    authorised(db, row, user)
    recon.reopen_bank_reconciliation(db, actor=user, row=row, **payload.model_dump())
    db.commit()
    return output(db, row)


@router.get('/{identity}/report')
def report(identity: uuid.UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db), printable: bool = False):
    row = get_row(db, identity)
    authorised(db, row, user)
    if row.preparation_json:
        raise HTTPException(409, 'Complete Review and save calculated balances before downloading the current report')
    if row.status == 'approved':
        from app.financial_report_snapshots import latest_snapshot, download_snapshot
        saved = latest_snapshot(db, 'bank', row.id)
        if saved is None:
            raise HTTPException(409, 'No immutable archive exists for this legacy approval; it will not be regenerated')
        data, name, media = download_snapshot(db, saved, user)
        if printable:
            # Serve the exact approved artifact after integrity, access and audit checks.
            # Never re-render an approved report with today's labels or renderer.
            from io import BytesIO
            from zipfile import ZipFile
            with ZipFile(BytesIO(data)) as archive:
                data = archive.read('report.html')
            name, media = 'approved-reconciliation.html', 'text/html'
    else:
        data = render_bank_html(capture_data(db, 'bank', row))
        name, media = 'draft-three-way.html', 'text/html'
    from app.download_headers import attachment_content_disposition_headers
    return Response(data, media_type=media, headers=attachment_content_disposition_headers(name))


@router.get('/statements')
def statement_choices(bank_id: uuid.UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    from app.reconciliation_matching import statement_imports
    return statement_imports(db, user, bank_id)


@router.get('/matching')
def matching_workspace(bank_id: uuid.UUID, as_of: str, import_ids: list[uuid.UUID] = Query(default=[]), all_imports: bool = False,
                       user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    from datetime import date
    from app.reconciliation_matching import workspace
    try:
        at = date.fromisoformat(as_of)
    except ValueError:
        raise HTTPException(422, 'Choose a valid reconciliation date')
    return workspace(db, user, bank_id, at, import_ids, all_imports=all_imports)


from app.schemas.three_way import ExactMatchesIn

@router.post('/matching/confirm-exact')
def confirm_exact_matches(payload: ExactMatchesIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    from app.reconciliation_matching import confirm_exact
    result = confirm_exact(db, user, payload)
    db.commit()
    return result


from app.schemas.three_way import ExactAccountMatchesIn

@router.post('/matching/confirm-accounts')
def confirm_account_matches(payload: ExactAccountMatchesIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    from app.reconciliation_matching import confirm_exact_accounts
    result = confirm_exact_accounts(db, user, payload.banks)
    db.commit()
    return result


@router.get('/{identity}')
def stored_report(identity: uuid.UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    service.require_three_way_access(user, db)
    row = get_row(db, identity)
    authorised(db, row, user)
    return output(db, row)
