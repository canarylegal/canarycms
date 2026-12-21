"""Run after migrations, with application writers stopped and the files volume mounted.

Retains existing, checksum-verified saved invoice bytes without changing invoices
or matter files. Missing or unverifiable originals remain explicitly unavailable.
Safe to rerun; never regenerates a historical approval document.
"""
import json
from app.db import SessionLocal
from app.invoice_archive import retain_existing_invoices

if __name__ == '__main__':
    with SessionLocal() as db:
        result = retain_existing_invoices(db)
        db.commit()
    print(json.dumps(result, sort_keys=True))
