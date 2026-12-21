"""Read the existing captured bank-side postings; never create another cashbook."""
from datetime import date
from fastapi import HTTPException
from sqlalchemy import select, or_
from app.accounting_dates import accounting_today
from app.bank_integrity import require_banking
from app.deps import require_case_access
from app.models import FirmBankAccount, LedgerEntry, LedgerAccount, Case, BankStatementLine, BankReconciliation
from app.reporting_cutoffs import accounting_cutoff, entry_effective_at, ledger_effective_at
from app.cashbook_warnings import warning_state
from app.three_way_service import latest_opening, signed, schedule


def cashbook(db, actor, *, bank_id=None, date_from=None, date_to=None):
    require_banking(actor, db)
    today = accounting_today()
    end = date_to or today
    if end > today or (date_from and date_from > end):
        raise HTTPException(422, 'Choose a valid cashbook period ending no later than today.')
    query = select(FirmBankAccount).where(FirmBankAccount.account_kind == 'client').order_by(FirmBankAccount.name, FirmBankAccount.id)
    if bank_id:
        query = query.where(FirmBankAccount.id == bank_id)
    banks = list(db.scalars(query))
    if bank_id and not banks:
        raise HTTPException(404, 'Client bank account not found')
    result = []
    for bank in banks:
        opening = latest_opening(db, bank.id)
        usable = opening is not None and opening.as_of <= end
        start = opening.as_of if usable else date.min
        issues = []
        if not usable:
            issues.append('No verified opening balance is available for this date. Balances are provisional.')
        elif date_from and date_from <= start:
            issues.append('Transactions through the verified opening date are represented by the opening evidence, not reconstructed cashbook entries.')
        # Authorise complete balances, including opening allocations. Never silently
        # omit restricted matters from a firm bank balance.
        clients, unallocated = schedule(db, bank.id, today, actor)
        if any(row['balance_pence'] < 0 for row in clients):
            issues.append('Negative individual client balances require investigation.')
        if any(row['balance_pence'] for row in unallocated):
            issues.append('Unallocated client balances require investigation.')
        if opening:
            import json
            historic, _ = schedule(db, bank.id, opening.as_of, actor)
            if historic != json.loads(opening.evidence_json)['clients']:
                issues.append('The client schedule differs from verified opening evidence.')
        rows = db.execute(select(LedgerEntry, LedgerAccount, Case)
            .join(LedgerAccount, LedgerAccount.id == LedgerEntry.account_id).join(Case, Case.id == LedgerAccount.case_id)
            .where(LedgerEntry.is_approved.is_(True), LedgerEntry.is_anticipated.is_(False),
                or_(LedgerEntry.firm_bank_account_id == bank.id, LedgerEntry.bank_evidence_account_id == bank.id),
                or_(ledger_effective_at() < accounting_cutoff(today), LedgerEntry.bank_evidence_at < accounting_cutoff(today)))).all()
        movements = []
        inconsistent_evidence = []
        for leg, account, matter in rows:
            require_case_access(matter.id, actor, db)
            if account.account_type != 'client' and leg.bank_evidence_account_id != bank.id:
                continue
            issue_count = len(issues)
            day = entry_effective_at(leg).date()
            if day > start and leg.firm_bank_account_id == bank.id and (leg.accounting_classification is None or leg.bank_evidence_at is None or leg.bank_evidence_amount_pence is None):
                issues.append(f'Incomplete cashbook evidence for posting {leg.pair_id}; no movement inferred.')
            evidence_state = dict(id=str(leg.id), pair_id=str(leg.pair_id), bank_id=str(leg.firm_bank_account_id), evidence_bank_id=str(leg.bank_evidence_account_id), date=str(day), evidence_date=str(leg.bank_evidence_at), amount=signed(leg), evidence_amount=leg.bank_evidence_amount_pence, classification=leg.accounting_classification)
            if leg.bank_evidence_account_id != bank.id or leg.bank_evidence_at is None or leg.bank_evidence_amount_pence is None:
                if len(issues) != issue_count: inconsistent_evidence.append(evidence_state)
                continue
            if leg.bank_evidence_at.date() != day or leg.firm_bank_account_id != bank.id or account.account_type != 'client':
                issues.append(f'Inconsistent bank allocation or date for posting {leg.pair_id}.')
            amount = leg.bank_evidence_amount_pence
            if (leg.accounting_classification == 'internal' and amount != 0) or (leg.accounting_classification != 'internal' and amount != signed(leg)):
                issues.append(f'Bank evidence disagrees with posting {leg.pair_id}.')
            if len(issues) != issue_count: inconsistent_evidence.append(evidence_state)
            if amount == 0:
                continue  # Internal matter allocations are not physical bank movements.
            movements.append(dict(pair_id=str(leg.pair_id), case_id=str(matter.id), case_number=matter.case_number,
                client_name=matter.client_name, description=leg.description, reference=leg.reference,
                date=leg.bank_evidence_at.date().isoformat(), amount_pence=amount, classification=leg.accounting_classification,
                entered_at=leg.posted_at, approved_at=leg.recognised_at, _order=str(leg.recognised_at or leg.posted_at)))
        # Accounting dates can be identical (midnight); use the recorded approval/entry
        # sequence within each day, never the random posting identifier.
        movements.sort(key=lambda r: (r['date'], r['_order'], r['pair_id']))
        # Current balance is independent of both selected period and search filters.
        current_start = opening.as_of if opening and opening.as_of <= today else date.min
        current = (opening.cashbook_balance_pence if opening and opening.as_of <= today else 0) + sum(r['amount_pence'] for r in movements if str(current_start) < r['date'] <= str(today))
        balance = opening.cashbook_balance_pence if usable else 0
        period_opening = balance
        receipts = payments = 0
        entries = []
        links = {str(line.matched_pair_id): line.statement_date for line in db.scalars(select(BankStatementLine).where(
            BankStatementLine.firm_bank_account_id == bank.id, BankStatementLine.matched_pair_id.is_not(None),
            BankStatementLine.ignored.is_(False), BankStatementLine.duplicate_of_id.is_(None)))}
        for item in movements:
            if not str(start) < item['date'] <= str(end):
                continue
            balance += item['amount_pence']
            if date_from and item['date'] < str(date_from):
                period_opening = balance
                continue
            amount = item['amount_pence']
            receipts += max(amount, 0); payments += max(-amount, 0)
            matched = links.get(item['pair_id'])
            status = ('correction' if item['classification'] == 'correction' else
                      'matched' if matched and matched <= end else 'matched_later' if matched else 'unmatched')
            entries.append({k:v for k,v in item.items() if k != '_order'} | dict(running_balance_pence=balance, matching_status=status))
        previous = db.scalar(select(BankReconciliation).where(BankReconciliation.firm_bank_account_id == bank.id,
            BankReconciliation.status == 'approved', BankReconciliation.period_end_date <= today)
            .order_by(BankReconciliation.period_end_date.desc()).limit(1))
        result.append(dict(bank_id=str(bank.id), bank_name=bank.name, last4=bank.account_number_last4,
            is_active=bank.is_active, current_balance_pence=current, current_as_of=str(today),
            opening_date=str(opening.as_of) if usable else None, opening_reference=(json.loads(opening.evidence_json).get('reference') if usable else None),
            opening_balance_pence=period_opening, closing_balance_pence=balance, receipts_pence=receipts, payments_pence=payments,
            last_reconciled_date=str(previous.period_end_date) if previous else None,
            last_statement_balance_pence=previous.statement_balance_pence if previous else None,
            verified=usable and not issues, issues=list(dict.fromkeys(issues)), entries=entries,
            **warning_state(db, bank, opening=opening, issues=issues, clients=clients, unallocated=unallocated, evidence=inconsistent_evidence, end=end, today=today)))
    return dict(as_of=str(today), date_from=str(date_from) if date_from else None, date_to=str(end), banks=result)
