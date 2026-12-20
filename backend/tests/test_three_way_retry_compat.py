"""Adding optional posting evidence must not invalidate pre-upgrade retry receipts."""
import hashlib
import json
import uuid
from app.ledger_integrity import request_receipt
from app.schemas.ledger import LedgerPostCreate


def test_omitted_classification_preserves_original_request_fingerprint():
    payload = LedgerPostCreate(description='Receipt',amount_pence=1200,client_direction='credit')
    context = uuid.uuid4()
    original = payload.model_dump(mode='json', exclude={'idempotency_key','accounting_classification','transaction_date'})
    expected = hashlib.sha256(json.dumps({'kind':'posting','context':str(context),'payload':original},
        sort_keys=True,separators=(',',':')).encode()).hexdigest()
    actual, previous = request_receipt(None,None,'posting',payload,context)
    assert actual == expected and previous is None
    explicit = payload.model_copy(update={'accounting_classification':'opening'})
    assert request_receipt(None,None,'posting',explicit,context)[0] != expected


def test_banking_pagination_keeps_every_statement_line_accessible():
    from tests.test_bank_integrity import fixture, new_line
    from app.bank_recon_service import list_statement_lines
    db, _, _, bank, _, imp, original, _ = fixture()
    for _ in range(501):
        new_line(db,imp)
    db.flush()
    first=list_statement_lines(db,firm_bank_account_id=bank.id)
    rest=list_statement_lines(db,firm_bank_account_id=bank.id,offset=500)
    assert len(first)==500 and len(rest)==2
    assert len({line.id for line in first+rest})==502
