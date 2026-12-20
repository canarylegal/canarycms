"""Versioned presentation for new reports; never rewrite stored financial evidence."""
import uuid
from app.models import Case, LedgerEntry
from sqlalchemy import select

def presentation(db, report):
    ids = {uuid.UUID(item['case_id']) for item in report['clients'] + report['cashbook'] if item.get('case_id')}
    matters = {str(matter.id): matter for matter in db.scalars(select(Case).where(Case.id.in_(ids)))} if ids else {}
    pairs = {uuid.UUID(item['pair_id']) for item in report['cashbook']}
    recognised = {str(leg.pair_id): str(leg.bank_evidence_at) for leg in db.scalars(select(LedgerEntry).where(
        LedgerEntry.pair_id.in_(pairs), LedgerEntry.bank_evidence_account_id == uuid.UUID(report['bank']['id'])))} if pairs else {}
    def labelled(item):
        matter = matters.get(item.get('case_id'))
        return {**item, 'client_name': matter.client_name if matter else '', 'matter_title': matter.title if matter else ''}
    clients = [labelled(item) for item in report['clients']]
    clients.sort(key=lambda item: (item['case_number'] or '', item['case_id']))
    opening = (report.get('opening') or {}).get('balance_pence', 0)
    running = opening
    cashbook = []
    for item in sorted(report['cashbook'], key=lambda item: (item['date'], recognised.get(item['pair_id'], ''), item['pair_id'])):
        running += item['amount_pence']
        cashbook.append({**labelled(item), 'running_balance_pence': running})
    return dict(version=1, cashbook=cashbook, clients=clients,
        debit_clients=[item for item in clients if item['balance_pence'] < 0],
        credit_total_pence=sum(item['balance_pence'] for item in clients if item['balance_pence'] > 0),
        debit_total_pence=-sum(item['balance_pence'] for item in clients if item['balance_pence'] < 0),
        opening_balance_pence=opening, closing_balance_pence=running)
