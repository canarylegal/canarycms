"""Explicit migration entries through the existing ledger, never a parallel book."""
import json
import uuid
from dataclasses import dataclass
from datetime import date
from fastapi import HTTPException
from pydantic import BaseModel, Field, ConfigDict
from app.schemas.ledger import LedgerPostCreate
from app.accounts_readiness import verified_opening
from app.accounting_dates import accounting_today
from app.bank_integrity import lock_bank
from app.accounting_periods import lock_periods
from app.three_way_service import require_three_way_access
from app.permission_checks import user_may_approve_reconciliations, assert_may_post_ledger
from app.ledger_operations import require_actor
from app.ledger_integrity import request_receipt, record_receipt
from app.ledger_audit import log_ledger_post
from app.audit import log_event


class OpeningMigrationCreate(BaseModel):
    case_id: uuid.UUID
    as_of: date
    reason: str = Field(min_length=1, max_length=2000)
    idempotency_key: uuid.UUID
    posting: LedgerPostCreate
    model_config = ConfigDict(extra='forbid')


@dataclass(frozen=True)
class _MigrationCapability:
    db: object
    actor_id: uuid.UUID
    payload: OpeningMigrationCreate


def permissions(db, actor, payload):
    require_actor(db, actor, payload.case_id)
    require_three_way_access(actor, db)
    if not user_may_approve_reconciliations(actor, db):
        raise HTTPException(403, 'A nominated reconciliation approver must authorise opening migration entries')
    assert_may_post_ledger(actor, payload.posting, db)


def validate_migration_capability(capability, db, actor, case_id, posting):
    if not isinstance(capability, _MigrationCapability) or capability.db is not db or capability.actor_id != actor.id or capability.payload.case_id != case_id or capability.payload.posting != posting:
        raise HTTPException(403, 'Invalid opening migration authorisation')
    payload = capability.payload
    permissions(db, actor, payload)
    if (not posting.client_direction or posting.office_direction or posting.anticipated
            or posting.accounting_classification not in ('opening', 'external')
            or not posting.firm_bank_account_id or not posting.transaction_date
            or posting.transaction_date > payload.as_of or payload.as_of > accounting_today()
            or not payload.reason.strip() or posting.idempotency_key is not None):
        raise HTTPException(422, 'Opening migration needs a client-only actual entry, explicit opening/external classification, bank, transaction date on or before the opening date, and a reason')
    lock_periods(db)
    lock_bank(db, posting.firm_bank_account_id)
    if verified_opening(db, posting.firm_bank_account_id):
        raise HTTPException(409, 'This bank already has a verified opening. Use the normal audited correction workflow.')


def post_opening_migration(db, actor, payload):
    permissions(db, actor, payload)
    fingerprint, previous = request_receipt(db, actor, 'opening_migration', payload, payload.case_id)
    if previous:
        return json.loads(previous.result_json)
    capability = _MigrationCapability(db, actor.id, payload)
    validate_migration_capability(capability, db, actor, payload.case_id, payload.posting)
    from app.ledger_service import post_transaction
    result = post_transaction(payload.case_id, payload.posting, actor, db, opening_migration=capability)
    log_ledger_post(db, actor_user_id=actor.id, case_id=payload.case_id, pair_id=result.pair_id, payload=payload.posting, is_approved=result.is_approved)
    output = dict(pair_id=str(result.pair_id), is_approved=result.is_approved, is_anticipated=False)
    record_receipt(db, actor, 'opening_migration', payload, fingerprint, result.pair_id, output)
    log_event(db,actor_user_id=actor.id,action='accounts.opening.migration',entity_type='ledger_pair',entity_id=str(result.pair_id),meta=dict(case_id=str(payload.case_id),bank_id=str(payload.posting.firm_bank_account_id),as_of=str(payload.as_of),reason=payload.reason.strip(),classification=payload.posting.accounting_classification))
    return output
