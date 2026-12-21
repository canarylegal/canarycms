"""Audited acknowledgement of cashbook findings, never accounting verification."""
import hashlib
import json
from fastapi import HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from datetime import date
import uuid
from app.audit import log_event
from app.bank_integrity import require_banking
from app.models import AuditEvent, FirmBankAccount, User

ACTION = 'accounts.cashbook_warning.dismiss'


def warning_state(db, bank, *, opening, issues, clients, unallocated, evidence, end, today):
    if not issues:
        return dict(warning_key=None, warning_dismissed=False, warning_dismissal=None)
    # Ignore today's moving date, but keep historical cutoffs separate. A different
    # finding, opening, client schedule or inconsistent posting needs fresh review.
    key = hashlib.sha256(json.dumps(dict(issues=sorted(set(issues)),
        opening=str(opening.id) if opening else None, clients=clients,
        unallocated=unallocated, evidence=sorted(evidence, key=lambda x:x['id']),
        historical_end=str(end) if end != today else None), sort_keys=True, default=str).encode()).hexdigest()
    event = db.scalar(select(AuditEvent).where(AuditEvent.action == ACTION,
        AuditEvent.entity_type == 'firm_bank_account', AuditEvent.entity_id == str(bank.id),
        AuditEvent.meta_json.contains(f'"warning_key":"{key}"'))
        .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc()).limit(1))
    meta = json.loads(event.meta_json or '{}') if event else {}
    dismissed = meta.get('warning_key') == key
    actor = db.get(User, event.actor_user_id) if dismissed and event.actor_user_id else None
    return dict(warning_key=key, warning_dismissed=dismissed,
        warning_dismissal=dict(at=event.created_at, by=actor.display_name if actor else 'Former user',
            reason=meta.get('reason', '')) if dismissed else None)


class DismissCashbookWarning(BaseModel):
    bank_id: uuid.UUID
    warning_key: str = Field(pattern=r'^[0-9a-f]{64}$')
    date_from: date | None = None
    date_to: date | None = None
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator('reason')
    @classmethod
    def reason_required(cls, value):
        if not value.strip():
            raise ValueError('Enter a reason for dismissing this warning.')
        return value.strip()


def dismiss_warning(db, actor, payload, *, ip=None, user_agent=None):
    from app.cashbook_service import cashbook
    require_banking(actor, db)
    # Serialise dismissals for the bank, including retries after a lost response.
    bank = db.scalar(select(FirmBankAccount).where(FirmBankAccount.id == payload.bank_id).with_for_update())
    if bank is None:
        raise HTTPException(404, 'Client bank account not found')
    result = cashbook(db, actor, bank_id=bank.id, date_from=payload.date_from, date_to=payload.date_to)
    book = result['banks'][0]
    if not book['warning_key'] or book['warning_key'] != payload.warning_key:
        raise HTTPException(409, 'Cashbook findings have changed. Refresh and review them before dismissing.')
    if not book['warning_dismissed']:
        log_event(db, actor_user_id=actor.id, action=ACTION, entity_type='firm_bank_account',
            entity_id=str(bank.id), ip=ip, user_agent=user_agent, meta=dict(
                warning_key=book['warning_key'], bank_id=str(bank.id), bank_name=bank.name,
                reason=payload.reason, date_from=result['date_from'], date_to=result['date_to'],
                verification_unchanged=True, issues=book['issues']))
    return dict(dismissed=True)
