"""Original approved artifacts are append-only, never regenerated for the archive."""
import hashlib
from fastapi import HTTPException
from sqlalchemy import select, or_
from app.models import AccountInvoiceDocument, CaseInvoice, File
from app.file_storage import FILES_ROOT, path_is_under_files_root


def retained_invoice(db, invoice_id):
    return db.scalar(select(AccountInvoiceDocument).where(AccountInvoiceDocument.invoice_id == invoice_id))


def checked_invoice_content(row):
    body = bytes(row.content)
    if hashlib.sha256(body).hexdigest() != row.sha256:
        raise HTTPException(409, 'Retained invoice failed integrity verification')
    return body


def retain_invoice(db, invoice, file, body, *, provenance):
    row = AccountInvoiceDocument(invoice_id=invoice.id,case_id=invoice.case_id,
        invoice_number=invoice.invoice_number,filename=file.original_filename,
        source_file_id=file.id,source_version=file.version,provenance=provenance,
        content=body,sha256=hashlib.sha256(body).hexdigest(),approved_at=invoice.approved_at)
    db.add(row)
    db.flush()
    return row


def retain_existing_invoices(db):
    """Deployment backfill: retain existing bytes, explicitly label their provenance.

    We cannot prove that a legacy file still equals its original approved version.
    Never fabricate an original by rendering an invoice again.
    """
    counts = dict(retained=0, unavailable=0, already_retained=0)
    for inv in db.scalars(select(CaseInvoice).where(or_(CaseInvoice.approved_at.is_not(None),CaseInvoice.status=='approved'))):
        if retained_invoice(db, inv.id):
            counts['already_retained'] += 1
            continue
        if inv.approved_at is None:
            counts['unavailable'] += 1
            continue
        file = db.get(File, inv.document_file_id) if inv.document_file_id else None
        try:
            path = (FILES_ROOT / file.storage_path).resolve() if file and file.storage_path else None
        except HTTPException:
            counts['unavailable'] += 1
            continue
        if not file or file.case_id != inv.case_id or not path or not path_is_under_files_root(path) or not path.is_file():
            counts['unavailable'] += 1
            continue
        body = path.read_bytes()
        if not file.checksum or hashlib.sha256(body).hexdigest() != file.checksum:
            counts['unavailable'] += 1
            continue
        retain_invoice(db, inv, file, body, provenance='legacy_saved_copy')
        counts['retained'] += 1
    return counts
