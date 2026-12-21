"""Durable preparation on the existing reconciliation record, never a cashbook."""
import json
from datetime import datetime, timedelta, timezone
from app.accounting_dates import accounting_today
from sqlalchemy import select
from fastapi import HTTPException
from app.models import BankReconciliation, FirmBankAccount
from app import three_way_service as service
from app.accounting_periods import lock_periods
from app.bank_integrity import lock_bank, require_open_period
from app.audit import log_event
from app.permission_checks import user_may_approve_reconciliations


def save_preparation(db, actor, payload):
    service.require_three_way_access(actor, db)
    lock_periods(db, exclusive=True)
    lock_bank(db, payload.firm_bank_account_id)
    from app.accounts_readiness import require_accounts_ready
    require_accounts_ready(db, payload.firm_bank_account_id)
    bank = db.get(FirmBankAccount, payload.firm_bank_account_id)
    if not bank or bank.account_kind != 'client':
        raise HTTPException(422, 'Choose a client bank account')
    require_open_period(db, bank.id, payload.period_end_date)
    service.schedule(db, bank.id, payload.period_end_date, actor)
    from app.statement_evidence_service import selected_evidence
    from app.reconciliation_matching import selected_imports
    evidence = selected_evidence(db, bank.id, payload.evidence_ids)
    imports = selected_imports(db, actor, bank.id, payload.statement_import_ids) if payload.statement_import_ids else []
    row = db.scalar(select(BankReconciliation).where(BankReconciliation.firm_bank_account_id == bank.id,
        BankReconciliation.period_end_date == payload.period_end_date).with_for_update())
    if row:
        service.authorise_report(db, row, actor)
        if row.status == 'approved':
            raise HTTPException(409, 'Reopen the approved reconciliation before changing it')
        if row.version != payload.expected_version:
            raise HTTPException(409, 'Reconciliation changed; open the latest draft before saving')
        if not row.three_way_json and not row.preparation_json:
            raise HTTPException(409, 'An original-format report exists at this date; retain its format and choose a new reconciliation date')
        row.version += 1
    else:
        if payload.expected_version is not None:
            raise HTTPException(409, 'Reconciliation no longer exists')
        row = BankReconciliation(firm_bank_account_id=bank.id, period_end_date=payload.period_end_date,
            status='draft', version=0, statement_balance_pence=0)
        db.add(row)
    data = payload.model_dump(mode='json', exclude={'firm_bank_account_id', 'period_end_date', 'expected_version'})
    data.update(evidence=evidence, imports=imports)
    row.preparation_json = service.encoded(data)
    row.prepared_by_user_id = actor.id
    row.prepared_at = datetime.now(timezone.utc)
    row.notes = payload.notes
    db.flush()
    log_event(db, actor_user_id=actor.id, action='bank.three_way.save_progress', entity_type='bank_reconciliation',
        entity_id=str(row.id), meta={'version': row.version, 'preparation': data})
    return row


def coverage(db, actor, today=None):
    service.require_three_way_access(actor, db)
    today = today or accounting_today()
    banks = list(db.scalars(select(FirmBankAccount).where(FirmBankAccount.account_kind == 'client').order_by(FirmBankAccount.name)))
    reports = list(db.scalars(select(BankReconciliation)))
    for row in reports:
        service.authorise_report(db, row, actor)
    items = []
    for bank in banks:
        rows = [row for row in reports if row.firm_bank_account_id == bank.id]
        approved = max((row for row in rows if row.status == 'approved'), key=lambda row: row.period_end_date, default=None)
        drafts = [row for row in rows if row.status != 'approved']
        future = bool(approved and approved.period_end_date > today)
        due = approved.period_end_date + timedelta(days=35) if approved and not future else None
        state = 'future_approval' if future else 'never_reconciled' if not approved else 'overdue' if due < today else 'due_soon' if due <= today+timedelta(days=7) else 'current'
        items.append(dict(bank_id=str(bank.id), bank_name=bank.name, active=bank.is_active,
            last_approved=str(approved.period_end_date) if approved else None,
            last_approved_id=str(approved.id) if approved else None,
            last_format=('three_way_v1' if approved.three_way_json else 'original') if approved else None,
            next_due=str(due) if due else None, state=state, draft_count=len(drafts),
            latest_draft=max((str(row.period_end_date) for row in drafts), default=None)))
    return dict(as_of=str(today), can_approve=user_may_approve_reconciliations(actor, db), accounts=items)
