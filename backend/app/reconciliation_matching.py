"""One reconciliation workspace; matching reuses the existing audited operations."""
import hashlib
import json
import re
import uuid
from collections import defaultdict
from datetime import date, timedelta
from fastapi import HTTPException
from sqlalchemy import select, func
from app.models import BankStatementImport, BankStatementLine, LedgerEntry, LedgerAccount, Case
from app.bank_integrity import require_banking
from app.bank_integrity import lock_bank
from app.bank_accounts_service import get_bank_account
from app.deps import require_case_access
from app.reporting_cutoffs import entry_effective_at, ledger_effective_at, accounting_cutoff, external_client_movement


def normalize(value):
    return re.sub(r'[^a-z0-9]', '', (value or '').lower())


def statement_imports(db, actor, bank_id):
    require_banking(actor, db)
    if get_bank_account(db, bank_id).account_kind != 'client':
        raise HTTPException(400, 'Client bank account required')
    imports = list(db.scalars(select(BankStatementImport).where(BankStatementImport.firm_bank_account_id == bank_id)
                             .order_by(BankStatementImport.imported_at.desc(), BankStatementImport.id)))
    lines = list(db.scalars(select(BankStatementLine).where(BankStatementLine.firm_bank_account_id == bank_id)))
    grouped = defaultdict(list)
    for line in lines:
        grouped[line.import_id].append(line)
    result = []
    for imp in imports:
        rows = grouped[imp.id]
        end = max((r.statement_date for r in rows), default=None)
        latest = [r for r in rows if r.statement_date == end]
        # A CSV's last transaction date need not be the statement closing date.
        # Multiple transactions on that date have no reliable ordering here.
        balance = latest[0].balance_pence if len(latest) == 1 else None
        result.append(dict(id=str(imp.id), filename=imp.filename or 'Earlier statement import',
            line_count=len(rows), period_from=str(min(r.statement_date for r in rows)) if rows else None,
            period_to=str(end) if end else None, closing_balance_hint_pence=balance))
    return result


def selected_imports(db, actor, bank_id, identities):
    available = {item['id']: item for item in statement_imports(db, actor, bank_id)}
    ids = sorted(set(map(str, identities)))
    if any(identity not in available for identity in ids):
        raise HTTPException(422, 'Every selected statement must belong to this bank')
    return [available[identity] for identity in ids]


def workspace(db, actor, bank_id, at, identities, *, all_imports=False):
    require_banking(actor, db)
    # Preview is read-only; confirmation rechecks under the existing bank lock.
    # Taking a write lock here would race this screen's own statement uploads.
    imports = statement_imports(db, actor, bank_id) if all_imports else selected_imports(db, actor, bank_id, identities)
    selected = {item['id'] for item in imports}
    lines = list(db.scalars(select(BankStatementLine).where(BankStatementLine.firm_bank_account_id == bank_id)
        .order_by(BankStatementLine.statement_date, BankStatementLine.created_at, BankStatementLine.id)))
    from app.models import BankReconciliation
    from app.three_way_service import latest_opening
    previous = db.scalar(select(func.max(BankReconciliation.period_end_date)).where(
        BankReconciliation.firm_bank_account_id == bank_id, BankReconciliation.status == 'approved',
        BankReconciliation.period_end_date < at))
    opening = latest_opening(db, bank_id)
    closes = [d for d in (previous, opening.as_of if opening and opening.as_of <= at else None) if d is not None]
    start = max(closes) + timedelta(days=1) if closes else None
    # A posting matched after the historical cutoff is still unavailable for a new match.
    matched = {line.matched_pair_id for line in lines if line.matched_pair_id}
    postings, post_by_pair = [], {}
    rows = db.execute(select(LedgerEntry, Case).join(LedgerAccount, LedgerAccount.id == LedgerEntry.account_id)
        .join(Case, Case.id == LedgerAccount.case_id).where(LedgerAccount.account_type == 'client',
            LedgerEntry.firm_bank_account_id == bank_id, LedgerEntry.is_approved.is_(True),
            LedgerEntry.is_anticipated.is_(False), ledger_effective_at() < accounting_cutoff(at),
            external_client_movement()).order_by(LedgerEntry.id)).all()
    from app.ledger_integrity import require_external_receipt
    counts = defaultdict(int)
    for leg, _ in rows:
        counts[leg.pair_id] += 1
    for leg, matter in rows:
        # Do not turn a restricted or incomplete candidate set into an apparently unique match.
        require_case_access(matter.id, actor, db)
        signed = leg.amount_pence if leg.direction == 'credit' else -leg.amount_pence
        day = entry_effective_at(leg).date()
        item = dict(pair_id=str(leg.pair_id), case_id=str(matter.id), case_number=matter.case_number,
            date=str(day), amount_pence=signed, description=leg.description, reference=leg.reference,
            classification=leg.accounting_classification)
        post_by_pair[str(leg.pair_id)] = item
        if leg.pair_id in matched or counts[leg.pair_id] != 1 or leg.amount_pence <= 0 or leg.accounting_classification in ('internal', 'opening', 'correction'):
            continue
        try:
            require_external_receipt(db, leg.pair_id)
        except HTTPException as exc:
            if exc.status_code != 409:
                raise
            continue
        item['exact_eligible'] = (leg.accounting_classification == 'external' and leg.bank_evidence_account_id == bank_id
            and leg.bank_evidence_amount_pence == signed and leg.bank_evidence_at is not None
            and leg.bank_evidence_at.date() == day)
        postings.append(item)
    by_amount, by_key, statement_keys, duplicate_groups = defaultdict(list), defaultdict(list), defaultdict(list), defaultdict(list)
    for item in postings:
        by_amount[item['amount_pence']].append(item)
        by_key[(item['date'], item['amount_pence'])].append(item)
    for line in lines:
        if not line.duplicate_of_id:
            duplicate_groups[(line.statement_date, line.amount_pence, line.description, line.reference or '')].append(line)
            if not line.matched_pair_id:
                # Ordinary ignored entries still compete; ignoring cannot manufacture uniqueness.
                statement_keys[(str(line.statement_date), line.amount_pence)].append(line)
    result = []
    for line in lines:
        if str(line.import_id) not in selected:
            continue
        if line.matched_pair_id:
            from app.bank_matching_service import _authorise_pair
            _authorise_pair(db, line.matched_pair_id, actor)
        key = (str(line.statement_date), line.amount_pence)
        possible = by_key[key]
        duplicates = [other for other in duplicate_groups[(line.statement_date, line.amount_pence, line.description, line.reference or '')] if other.id != line.id]
        exact = None
        reason = ''
        if not line.ignored and not line.matched_pair_id and not line.duplicate_of_id and line.statement_date <= at:
            if duplicates:
                reason = 'Possible overlapping import; review the original entry.'
            elif len(possible) == 1 and len(statement_keys[key]) == 1:
                candidate = possible[0]
                if not candidate['exact_eligible']:
                    reason = 'Accounting classification or bank-side evidence needs review.'
                elif normalize(line.reference) and normalize(candidate['reference']) and normalize(line.reference) != normalize(candidate['reference']):
                    reason = 'Payment references disagree; choose a match explicitly.'
                else:
                    exact = candidate['pair_id']
                    reason = 'Unique date, amount and direction match on this bank.'
            elif len(possible) > 1 or len(statement_keys[key]) > 1:
                reason = 'Multiple entries share this date and amount; choose explicitly.'
            else:
                reason = 'No exact match; review eligible postings.'
        status = ('duplicate' if line.duplicate_of_id else 'matched' if line.matched_pair_id else
                  'ignored' if line.ignored else 'after_date' if line.statement_date > at else
                  'possible_duplicate' if duplicates else 'exact' if exact else
                  'ambiguous' if len(possible) > 1 or len(statement_keys[key]) > 1 else 'unmatched')
        result.append(dict(id=str(line.id), import_id=str(line.import_id), version=line.version,
            date=str(line.statement_date), amount_pence=line.amount_pence, description=line.description, reference=line.reference,
            status=status, exact_pair_id=exact, matched_pair_id=str(line.matched_pair_id) if line.matched_pair_id else None,
            matched_posting=post_by_pair.get(str(line.matched_pair_id)), reason=reason,
            candidate_count=len(by_amount[line.amount_pence]),
            duplicate_originals=[dict(id=str(other.id), import_id=str(other.import_id), date=str(other.statement_date),
                description=other.description, amount_pence=other.amount_pence) for other in duplicates if other.matched_pair_id and not other.ignored]))
    # Token covers the complete matching evidence, including competitors outside selected imports.
    evidence = dict(bank_id=str(bank_id), at=str(at), period_start=str(start), selected=sorted(selected), postings=postings,
        lines=[dict(id=str(l.id), version=l.version, date=str(l.statement_date), amount=l.amount_pence,
                    description=l.description, reference=l.reference, matched=str(l.matched_pair_id), ignored=l.ignored,
                    duplicate=str(l.duplicate_of_id)) for l in lines])
    token = hashlib.sha256(json.dumps(evidence, sort_keys=True, default=str).encode()).hexdigest()
    totals = dict(total=len(result), matched=sum(r['status'] == 'matched' for r in result),
        exact=sum(r['status'] == 'exact' for r in result), duplicates=sum(r['status'] == 'duplicate' for r in result),
        needs_attention=sum(r['status'] not in ('matched', 'duplicate') for r in result))
    return dict(token=token, lines=result, postings=postings, totals=totals, imports=imports, period_start=str(start) if start else None, period_end=str(at))


def confirm_exact(db, actor, payload):
    from app.accounting_periods import lock_periods
    from app.bank_matching_service import match_line
    lock_periods(db, exclusive=True)
    lock_bank(db, payload.bank_id)
    plan = workspace(db, actor, payload.bank_id, payload.as_of, payload.import_ids, all_imports=payload.all_imports)
    if payload.token != plan['token']:
        raise HTTPException(409, 'Matching evidence changed. Refresh and review the exact matches again.')
    allowed = {line['id']: line for line in plan['lines'] if line['exact_pair_id']}
    if len({str(item.line_id) for item in payload.matches}) != len(payload.matches):
        raise HTTPException(422, 'Each statement entry can be confirmed only once')
    for item in payload.matches:
        row = allowed.get(str(item.line_id))
        if not row or row['exact_pair_id'] != str(item.pair_id) or row['version'] != item.expected_version:
            raise HTTPException(409, 'An entry is no longer an exact match. Refresh and review again.')
    # Savepoint also guarantees no partial batch if a later line is locked or invalid.
    with db.begin_nested():
        for item in payload.matches:
            match_line(db, line_id=item.line_id, ledger_pair_id=item.pair_id, actor=actor, expected_version=item.expected_version)
    return dict(confirmed=len(payload.matches))


def confirm_exact_accounts(db, actor, batches):
    """Confirm independent one-to-one matches atomically across selected bank accounts."""
    from app.accounting_periods import lock_periods
    require_banking(actor, db)
    if len({item.bank_id for item in batches}) != len(batches):
        raise HTTPException(422, 'Each bank account must appear only once')
    lock_periods(db, exclusive=True)
    ordered = sorted(batches, key=lambda item: str(item.bank_id))
    for item in ordered:
        lock_bank(db, item.bank_id)
    with db.begin_nested():
        count = sum(confirm_exact(db, actor, item)['confirmed'] for item in ordered)
    return dict(confirmed=count)
