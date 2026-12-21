"""Atomic imports and retained originals using the existing banking controls."""
import hashlib
import uuid
from datetime import datetime, timezone
from pathlib import PurePosixPath
from fastapi import HTTPException
from sqlalchemy import select
from app.models import BankStatementImport, BankStatementLine
from app.models.bank_evidence import BankStatementEvidence
from app.bank_accounts_service import get_bank_account
from app.bank_integrity import lock_bank, require_open_period
from app.audit import log_event

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_REPORT_BYTES = 50 * 1024 * 1024
TYPES = {'.csv': 'text/csv', '.pdf': 'application/pdf', '.ofx': 'application/x-ofx', '.qfx': 'application/x-ofx'}


def require_access(db, actor, bank_id):
    from app.three_way_service import require_three_way_access
    require_three_way_access(actor, db)
    if get_bank_account(db, bank_id).account_kind != 'client':
        raise HTTPException(400, 'Client bank account required')


def checked_content(row):
    content = bytes(row.content)
    if len(content) != row.size_bytes or hashlib.sha256(content).hexdigest() != row.sha256:
        raise HTTPException(409, 'Statement attachment failed integrity verification')
    return content


def metadata(db, row):
    imp = db.scalar(select(BankStatementImport).where(
        BankStatementImport.firm_bank_account_id == row.firm_bank_account_id,
        BankStatementImport.content_sha256 == row.sha256))
    dates = list(db.scalars(select(BankStatementLine.statement_date).where(BankStatementLine.import_id == imp.id))) if imp else []
    return dict(id=str(row.id), filename=row.filename, content_type=row.content_type,
        size_bytes=row.size_bytes, sha256=row.sha256,
        import_id=str(imp.id) if imp else None, line_count=imp.line_count if imp else None,
        period_from=str(min(dates)) if dates else None, period_to=str(max(dates)) if dates else None)


def selected_evidence(db, bank_id, identities):
    result, total = [], 0
    for identity in sorted(set(map(str, identities))):
        row = db.get(BankStatementEvidence, uuid.UUID(identity))
        if row is None or row.firm_bank_account_id != bank_id:
            raise HTTPException(422, 'Every statement attachment must belong to the selected bank')
        checked_content(row)
        total += row.size_bytes
        result.append(metadata(db, row))
    if total > MAX_REPORT_BYTES:
        raise HTTPException(413, 'Selected statement attachments exceed 50 MB')
    return result


def retain(db, actor, bank_id, at, filename, content, import_transactions=False):
    require_access(db, actor, bank_id)
    lock_bank(db, bank_id)
    require_open_period(db, bank_id, at)
    name = PurePosixPath((filename or '').replace('\\', '/')).name
    extension = PurePosixPath(name).suffix.lower()
    if not name or len(name) > 300 or any(ord(c) < 32 for c in name) or extension not in TYPES:
        raise HTTPException(422, 'Choose a PDF, CSV, OFX or QFX statement with a valid filename')
    if not content or len(content) > MAX_FILE_BYTES:
        raise HTTPException(413, 'Statement files must be non-empty and no larger than 10 MB')
    if extension == '.pdf' and not content.startswith(b'%PDF-'):
        raise HTTPException(422, 'The file is not a PDF document')
    if import_transactions and extension == '.pdf':
        raise HTTPException(422, 'Use CSV, OFX or QFX to import transactions; PDFs are evidence only')
    digest = hashlib.sha256(content).hexdigest()
    warnings = []
    if import_transactions:
        existing = db.scalar(select(BankStatementImport).where(
            BankStatementImport.firm_bank_account_id == bank_id, BankStatementImport.content_sha256 == digest))
        if existing:
            warnings.append('This exact file was already imported. Its existing transactions have been linked; no transactions were added.')
        else:
            from app.bank_recon_service import import_statement
            imp = import_statement(db, firm_bank_account_id=bank_id, filename=name, content=content, actor=actor)
            warnings.extend(getattr(imp, 'validation_warnings', []))
    row = db.scalar(select(BankStatementEvidence).where(BankStatementEvidence.firm_bank_account_id == bank_id,
                                                      BankStatementEvidence.sha256 == digest))
    if row is None:
        row = BankStatementEvidence(firm_bank_account_id=bank_id, filename=name, content_type=TYPES[extension],
            content=content, sha256=digest, size_bytes=len(content), uploaded_by_user_id=actor.id,
            uploaded_at=datetime.now(timezone.utc))
        db.add(row); db.flush()
    checked_content(row)
    data = metadata(db, row)
    log_event(db, actor_user_id=actor.id, action='bank.statement.evidence.retain', entity_type='bank_statement_evidence',
        entity_id=str(row.id), meta={**data, 'bank_id': str(bank_id), 'reconciliation_date': str(at), 'import_requested': import_transactions})
    return dict(evidence=data, warnings=warnings)


def archive_files(db, bank_id, evidence):
    files = {}
    for item in evidence:
        row = db.get(BankStatementEvidence, uuid.UUID(item['id']))
        if row is None or row.firm_bank_account_id != bank_id or row.sha256 != item['sha256']:
            raise HTTPException(409, 'Statement evidence changed; review before approval')
        files[f"statements/{row.id}/{row.filename}"] = checked_content(row)
    return files


def retain_original(db, actor, bank_id, filename, content):
    """Retain validated imports even for cashiers without formal-report access."""
    name=PurePosixPath(filename.replace('\\','/')).name[:300] or 'statement.csv'
    digest=hashlib.sha256(content).hexdigest()
    row=db.scalar(select(BankStatementEvidence).where(BankStatementEvidence.firm_bank_account_id==bank_id,BankStatementEvidence.sha256==digest))
    if row is None:
        row=BankStatementEvidence(firm_bank_account_id=bank_id,filename=name,content_type=TYPES.get(PurePosixPath(name).suffix.lower(),'application/octet-stream'),content=content,sha256=digest,size_bytes=len(content),uploaded_by_user_id=actor.id,uploaded_at=datetime.now(timezone.utc))
        db.add(row);db.flush()
    checked_content(row)
    return row
