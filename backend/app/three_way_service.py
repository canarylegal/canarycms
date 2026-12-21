"""Bank evidence versus matter allocations, with explicit cutover and timing evidence."""
import json
import hashlib
import uuid
from collections import defaultdict
from datetime import date, datetime, timezone

from fastapi import HTTPException
from sqlalchemy import select, or_
from app.accounting_periods import lock_periods
from app.audit import log_event
from app.bank_integrity import lock_bank, require_banking, require_open_period
from app.bank_accounts_service import get_bank_account
from app.deps import require_case_access
from app.models import (BankOpeningBalance, BankStatementLine, LedgerEntry, LedgerAccount,
                        Case, InterMatterJournal, LedgerOperation, BankReconciliation)
from app.permission_checks import user_may_approve_reconciliations, user_may_run_reports
from app.reporting_cutoffs import entry_effective_at, ledger_effective_at, accounting_cutoff


def encoded(value):
    return json.dumps(value, default=str, sort_keys=True)


def signed(leg):
    return leg.amount_pence if leg.direction == 'credit' else -leg.amount_pence


def require_three_way_access(actor, db):
    require_banking(actor, db)
    if not user_may_run_reports(actor, db):
        raise HTTPException(403, 'You do not have permission to run reports.')


def latest_opening(db, bank_id):
    return db.scalar(select(BankOpeningBalance).where(BankOpeningBalance.firm_bank_account_id == bank_id)
                     .order_by(BankOpeningBalance.verified_at.desc(), BankOpeningBalance.id).limit(1))


def ledger_rows(db, at):
    return db.execute(select(LedgerEntry, LedgerAccount, Case)
        .join(LedgerAccount, LedgerAccount.id == LedgerEntry.account_id)
        .join(Case, Case.id == LedgerAccount.case_id)
        .where(LedgerEntry.is_approved.is_(True), LedgerEntry.is_anticipated.is_(False),
               ledger_effective_at() < accounting_cutoff(at)).order_by(LedgerEntry.id)).all()


def schedule(db, bank_id, at, actor):
    balances = defaultdict(int)
    unallocated = defaultdict(int)
    labels = {}
    for leg, account, matter in ledger_rows(db, at):
        if account.account_type != 'client':
            continue
        if leg.firm_bank_account_id in (None, bank_id):
            require_case_access(matter.id, actor, db)
            labels[str(matter.id)] = matter.case_number
            target = unallocated if leg.firm_bank_account_id is None else balances
            target[str(matter.id)] += signed(leg)
    render = lambda source: [dict(case_id=k, case_number=labels[k], balance_pence=v)
                             for k, v in sorted(source.items())]
    return render(balances), render(unallocated)


def verify_opening(db, actor, payload):
    require_three_way_access(actor, db)
    if not user_may_approve_reconciliations(actor, db):
        raise HTTPException(403, 'A nominated reconciliation approver must verify opening balances')
    lock_periods(db, exclusive=True)
    lock_bank(db, payload.firm_bank_account_id)
    bank = get_bank_account(db, payload.firm_bank_account_id)
    if bank.account_kind != 'client':
        raise HTTPException(400, 'Client bank account required')
    from app.accounting_dates import accounting_today
    if payload.as_of > accounting_today():
        raise HTTPException(422, 'An opening balance must be verified at a date that has already occurred')
    previous = latest_opening(db, bank.id)
    if payload.previous_id != (previous.id if previous else None):
        raise HTTPException(409, 'Opening evidence changed; reload before verifying')
    require_open_period(db, bank.id, min(payload.as_of, previous.as_of) if previous else payload.as_of)
    clients, unallocated = schedule(db, bank.id, payload.as_of, actor)
    if any(r['balance_pence'] < 0 for r in clients) or any(r['balance_pence'] for r in unallocated):
        raise HTTPException(409, 'Resolve negative or unallocated client balances before verifying the opening')
    if sum(r['balance_pence'] for r in clients) != payload.cashbook_balance_pence:
        raise HTTPException(409, 'Opening cashbook balance does not equal the opening client schedule')
    entries = {str(e.pair_id): (e, a) for e, a, _ in ledger_rows(db, payload.as_of)
               if a.account_type == 'client' and e.firm_bank_account_id == bank.id}
    outstanding = []
    from app.ledger_integrity import require_external_receipt
    for pair, reason in payload.outstanding.items():
        found = entries.get(str(pair))
        if not found:
            raise HTTPException(422, 'Opening outstanding item must be an approved client posting on this bank by the opening date')
        leg, _ = found
        require_external_receipt(db, leg.pair_id)
        if leg.accounting_classification in ('internal', 'opening', 'correction'):
            raise HTTPException(422, 'Only external receipts and payments can be outstanding')
        if db.scalar(select(BankStatementLine.id).where(BankStatementLine.matched_pair_id == leg.pair_id,
                BankStatementLine.statement_date <= payload.as_of)):
            raise HTTPException(409, 'An opening outstanding item is already presented by the opening date')
        outstanding.append(dict(pair_id=str(pair), amount_pence=signed(leg), reason=reason,
                                description=leg.description))
    if payload.statement_balance_pence + sum(r['amount_pence'] for r in outstanding) != payload.cashbook_balance_pence:
        raise HTTPException(409, 'Opening statement plus outstanding receipts less payments must equal the opening cashbook')
    from app.statement_evidence_service import selected_evidence
    if not payload.evidence_ids:
        raise HTTPException(422, 'Attach the bank statement supporting the opening balance before verification')
    attachments = selected_evidence(db, bank.id, payload.evidence_ids)
    evidence = dict(statement_evidence=attachments, reference=payload.reference, reason=payload.reason, clients=clients,
                    outstanding=outstanding, statement_ids=[str(x) for x in db.scalars(select(BankStatementLine.id).where(
                        BankStatementLine.firm_bank_account_id == bank.id, BankStatementLine.statement_date <= payload.as_of))])
    row = BankOpeningBalance(firm_bank_account_id=bank.id, as_of=payload.as_of,
        cashbook_balance_pence=payload.cashbook_balance_pence, statement_balance_pence=payload.statement_balance_pence,
        evidence_json=encoded(evidence), verified_by_user_id=actor.id, verified_at=datetime.now(timezone.utc),
        previous_id=previous.id if previous else None)
    db.add(row); db.flush()
    log_event(db, actor_user_id=actor.id, action='bank.opening.verify', entity_type='bank_opening_balance',
              entity_id=str(row.id), meta={'bank_id': str(bank.id), 'previous_id': str(row.previous_id), **evidence})
    return row


def previous_reconciliation(db, actor, bank_id, at):
    """A prior formal record is evidence; never turn an older draft into an approval."""
    row = db.scalar(select(BankReconciliation).where(
        BankReconciliation.firm_bank_account_id == bank_id,
        BankReconciliation.period_end_date < at,
        or_(BankReconciliation.three_way_json.is_not(None), BankReconciliation.preparation_json.is_not(None)))
        .order_by(BankReconciliation.period_end_date.desc()).limit(1))
    if row:
        authorise_report(db, row, actor)
    return row


def continuity_details(db, actor, bank_id, at, cashbook, cash):
    row = previous_reconciliation(db, actor, bank_id, at)
    if not row:
        return None, []
    if not row.three_way_json or row.preparation_json:
        return None, ['The preceding reconciliation is an unfinished draft; complete it before continuing the reconciliation chain.']
    prior = json.loads(row.three_way_json)
    issues = []
    if row.status != 'approved':
        issues.append('The preceding reconciliation is a draft or has been reopened; approve it before continuing the reconciliation chain.')
    else:
        # Recheck the prior cutoff from posting evidence, without rebasing the cashbook
        # or recursively recalculating the entire history.
        current = calculate(db, actor, bank_id, row.period_end_date,
            row.statement_balance_pence, prior['statement_reference'], prior['timing'], include_continuity=False)
        keys = ('opening', 'cashbook', 'clients', 'unallocated', 'outstanding', 'unmatched',
                'confirmed_duplicates', 'issues', 'cashbook_balance_pence', 'client_ledger_total_pence')
        if any(current.get(key) != prior.get(key) for key in keys):
            issues.append('The preceding approved reconciliation no longer agrees with its historical accounting evidence; reopen and correct it before continuing.')
        link = prior.get('continuity')
        if link:
            predecessor = previous_reconciliation(db, actor, bank_id, row.period_end_date)
            if not predecessor or predecessor.status != 'approved' or str(predecessor.id) != link['id'] or predecessor.version != link['version']:
                issues.append('The preceding reconciliation references an approval that has changed; review and reapprove the affected chain.')
    movement = sum(item['amount_pence'] for item in cashbook if item['date'] > str(row.period_end_date))
    difference = cash - prior['cashbook_balance_pence'] - movement
    if difference:
        issues.append('The cashbook does not roll forward from the preceding reconciliation; investigate historical corrections or opening changes.')
    return dict(id=str(row.id), version=row.version, date=str(row.period_end_date), status=row.status,
        evidence_sha256=hashlib.sha256(row.three_way_json.encode()).hexdigest(),
        approved_at=str(row.approved_at) if row.approved_at else None,
        statement_balance_pence=prior['statement_balance_pence'], cashbook_balance_pence=prior['cashbook_balance_pence'],
        client_ledger_total_pence=prior['client_ledger_total_pence'], reference=prior['statement_reference'],
        period_movement_pence=movement, roll_forward_difference_pence=difference), issues


def calculate(db, actor, bank_id, at, statement_balance, statement_reference, timing, *, include_continuity=True):
    require_three_way_access(actor, db)
    lock_periods(db, exclusive=True)
    lock_bank(db, bank_id)
    bank = get_bank_account(db, bank_id)
    if bank.account_kind != 'client':
        raise HTTPException(400, 'Client bank account required')
    clients, unallocated = schedule(db, bank_id, at, actor)
    issues = []
    opening = latest_opening(db, bank_id)
    opening_data = json.loads(opening.evidence_json) if opening else {}
    usable = opening is not None and opening.as_of <= at
    if not usable:
        issues.append('A verified opening balance on or before this date is required.')
    baseline = opening.cashbook_balance_pence if usable else 0
    start = opening.as_of if usable else date.min
    if usable:
        current, _ = schedule(db, bank_id, opening.as_of, actor)
        if current != opening_data['clients']:
            issues.append('The historical client schedule differs from the verified opening; investigate and reverify.')
    client_total = sum(r['balance_pence'] for r in clients)
    if any(r['balance_pence'] < 0 for r in clients):
        issues.append('Negative individual client balances require correction; they have not been excluded.')
    if any(r['balance_pence'] != 0 for r in unallocated):
        issues.append('Unallocated client balances exist; bank totals are incomplete until reviewed.')
    rows = ledger_rows(db, at)
    # Bank recognition is evaluated independently of the matter-side cutoff.
    bank_rows = db.execute(select(LedgerEntry, LedgerAccount, Case)
        .join(LedgerAccount, LedgerAccount.id == LedgerEntry.account_id)
        .join(Case, Case.id == LedgerAccount.case_id)
        .where(LedgerEntry.is_approved.is_(True), LedgerEntry.is_anticipated.is_(False),
               LedgerEntry.bank_evidence_account_id == bank_id,
               LedgerEntry.bank_evidence_at < accounting_cutoff(at))).all()
    rows = list({leg.id: (leg, account, matter) for leg, account, matter in rows + bank_rows}.values())
    cashbook, candidates = [], {}
    for leg, account, matter in rows:
        effective = entry_effective_at(leg).date()
        relevant = leg.firm_bank_account_id == bank_id and account.account_type == 'client' and start < effective <= at
        bank_relevant = (leg.bank_evidence_account_id == bank_id and leg.bank_evidence_at is not None
                         and start < leg.bank_evidence_at.date() <= at)
        if not (relevant or bank_relevant):
            continue
        require_case_access(matter.id, actor, db)
        classification = leg.accounting_classification
        if relevant and (classification is None or leg.bank_evidence_amount_pence is None or leg.bank_evidence_at is None):
            issues.append(f'Unclassified or incomplete posting {leg.pair_id}; no cash movement has been inferred.')
        if relevant and leg.bank_evidence_account_id != bank_id:
            issues.append(f'Bank allocation disagrees with posting evidence for {leg.pair_id}.')
        if bank_relevant:
            amount = leg.bank_evidence_amount_pence
            if amount is None or leg.bank_evidence_at is None:
                issues.append(f'Incomplete bank evidence for {leg.pair_id}.')
                continue
            if leg.bank_evidence_at.date() != effective:
                issues.append(f'Bank and matter recognition dates disagree for {leg.pair_id}.')
            if account.account_type != 'client' or leg.firm_bank_account_id != bank_id:
                issues.append(f'Bank evidence has an inconsistent client allocation for {leg.pair_id}.')
            if classification == 'opening':
                issues.append(f'Opening posting {leg.pair_id} is not covered by verified opening evidence.')
            if classification != 'internal' and amount != signed(leg):
                issues.append(f'Bank amount disagrees with matter amount for {leg.pair_id}.')
            if classification == 'internal' and amount != 0:
                issues.append(f'Internal transfer {leg.pair_id} incorrectly records a bank movement.')
            item = dict(pair_id=str(leg.pair_id), case_id=str(matter.id), case_number=matter.case_number,
                        date=leg.bank_evidence_at.date().isoformat(), description=leg.description,
                        reference=leg.reference, classification=classification, amount_pence=amount)
            cashbook.append(item)
            if classification == 'external':
                candidates[item['pair_id']] = item
    counts = defaultdict(int)
    for leg, account, _ in rows:
        if account.account_type == 'client':
            counts[str(leg.pair_id)] += 1
    if any(counts.get(item['pair_id'], 0) != 1 for item in cashbook):
        issues.append('Bank evidence does not correspond to exactly one client posting per transaction.')
    # Both sides of each internal allocation must remain balanced at this date/bank.
    internal = defaultdict(int)
    journals = list(db.scalars(select(InterMatterJournal)))
    links = {p: j.id for j in journals for p in (j.from_pair_id, j.to_pair_id)}
    for leg, account, _ in rows:
        if leg.bank_evidence_account_id == bank_id and leg.accounting_classification == 'internal' and leg.pair_id not in links:
            issues.append(f'Internal posting {leg.pair_id} has no linked transfer.')
        if account.account_type == 'client' and leg.firm_bank_account_id == bank_id and leg.pair_id in links and entry_effective_at(leg).date() <= at:
            internal[str(links[leg.pair_id])] += signed(leg)
    if any(internal.values()):
        issues.append('An internal matter transfer is incomplete or allocated inconsistently.')
    if usable:
        for item in opening_data['outstanding']:
            candidates[item['pair_id']] = {**item, 'classification': 'migration_outstanding', 'date': str(start)}
    # Corrections are not external payments, and neither side of a reversal is a timing item.
    reversals = list(db.scalars(select(LedgerOperation).where(LedgerOperation.kind == 'reverse_posting',
                                                            LedgerOperation.created_at < accounting_cutoff(at))))
    reversed_pairs = {str(p) for r in reversals for p in (r.reverses_id, r.result_id)}
    for pair in reversed_pairs:
        candidates.pop(pair, None)
    statements = list(db.scalars(select(BankStatementLine).where(
        BankStatementLine.firm_bank_account_id == bank_id, BankStatementLine.statement_date <= at)
        .order_by(BankStatementLine.statement_date, BankStatementLine.id)))
    # Include already matched external postings in the lookup, including the opening outstanding list.
    all_external = dict(candidates)
    unmatched = []
    confirmed_duplicates = []
    by_id = {line.id: line for line in statements}
    fingerprints = defaultdict(list)
    for line in statements:
        pair = str(line.matched_pair_id) if line.matched_pair_id else None
        if line.statement_date <= start:
            if usable and str(line.id) not in opening_data['statement_ids']:
                issues.append(f'Statement {line.id} was added inside the verified opening period; reverify the opening.')
            continue
        if line.duplicate_of_id:
            from app.bank_matching_service import duplicate_equivalent
            original = by_id.get(line.duplicate_of_id)
            if line.ignored and original and original.matched_pair_id and duplicate_equivalent(line, original):
                confirmed_duplicates.append(dict(id=str(line.id), original_id=str(original.id), date=str(line.statement_date),
                                                 description=line.description, amount_pence=line.amount_pence))
                continue
            issues.append(f'Duplicate decision {line.id} no longer has a valid matched original; review it.')
        fingerprints[(str(line.statement_date), line.amount_pence, line.reference or '', line.description)].append(str(line.id))
        item = all_external.get(pair)
        if item and item['amount_pence'] == line.amount_pence and not line.ignored:
            candidates.pop(pair, None)
        else:
            unmatched.append(dict(id=str(line.id), date=str(line.statement_date), amount_pence=line.amount_pence,
                                  description=line.description, reference=line.reference, ignored=line.ignored))
            if pair:
                issues.append(f'Statement match {line.id} is inconsistent with the cashbook at this cutoff.')
    for ids in fingerprints.values():
        if len(ids) > 1 and any(str(line.id) in ids and not line.matched_pair_id for line in statements):
            issues.append('Potential overlapping statement imports: ' + ', '.join(ids))
    if unmatched:
        issues.append('Unexplained or ignored bank transactions remain; none reduce the reconciliation difference.')
    outstanding = []
    stale = set(timing) - set(candidates)
    if stale:
        issues.append('Previously selected timing items are no longer outstanding; refresh the timing review.')
    for pair, item in sorted(candidates.items()):
        reason = timing.get(pair, '')
        outstanding.append({**item, 'reason': reason, 'confirmed': bool(reason.strip())})
    if any(not r['confirmed'] for r in outstanding):
        issues.append('Outstanding postings require individual timing explanations; they are not automatically adjustments.')
    adjustment = sum(r['amount_pence'] for r in outstanding if r['confirmed'])
    cash = baseline + sum(r['amount_pence'] for r in cashbook)
    adjusted = statement_balance + adjustment
    continuity = None
    if include_continuity:
        continuity, continuity_issues = continuity_details(db, actor, bank_id, at, cashbook, cash)
        issues.extend(continuity_issues)
    return dict(format='three_way_v1', bank=dict(id=str(bank.id), name=bank.name,
                    sort_code=bank.sort_code, last4=bank.account_number_last4), date=str(at),
                statement_reference=statement_reference, statement_balance_pence=statement_balance,
                adjusted_bank_balance_pence=adjusted, cashbook_balance_pence=cash,
                client_ledger_total_pence=client_total, bank_to_cashbook_difference_pence=adjusted-cash,
                cashbook_to_ledger_difference_pence=cash-client_total,
                opening=dict(id=str(opening.id), date=str(start), balance_pence=baseline,
                    verified_by=str(opening.verified_by_user_id), verified_at=str(opening.verified_at), **opening_data) if usable else None,
                cashbook=cashbook, clients=clients, unallocated=unallocated, outstanding=outstanding,
                unmatched=unmatched, confirmed_duplicates=confirmed_duplicates, issues=sorted(set(issues)), timing=timing, continuity=continuity)

def apply_data(row, data):
    row.three_way_json = encoded(data)
    row.ledger_total_pence = data['client_ledger_total_pence']
    row.unpresented_total_pence = sum(r['amount_pence'] for r in data['outstanding'] if r['confirmed'])
    row.unmatched_statement_total_pence = sum(r['amount_pence'] for r in data['unmatched'])
    row.difference_pence = data['bank_to_cashbook_difference_pence']



def authorise_report(db, row, actor):
    require_banking(actor, db)
    if row.three_way_json or row.preparation_json:
        require_three_way_access(actor, db)
    if row.preparation_json:
        schedule(db, row.firm_bank_account_id, row.period_end_date, actor)
    if row.three_way_json:
        data = json.loads(row.three_way_json)
        for item in data['clients'] + data['unallocated'] + data['cashbook'] + (data.get('opening') or {}).get('clients', []):
            require_case_access(uuid.UUID(item['case_id']), actor, db)
