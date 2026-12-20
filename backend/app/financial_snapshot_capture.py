"""One PostgreSQL statement freezes report labels and source rows together."""

import json
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from sqlalchemy import select, func, literal_column
from sqlalchemy.orm import aliased
from app.models import (
    BankReconciliation,
    BankStatementLine,
    Case,
    ClientAccountReconciliation,
    FirmBankAccount,
    FirmSettings,
    LedgerAccount,
    LedgerEntry,
    User,
)
from app.reporting_cutoffs import ledger_effective_at
from app.docx_util import write_client_account_reconcile_report_docx


def encode(value):
    if isinstance(value, datetime):
        return (
            value.replace(tzinfo=timezone.utc)
            if value.tzinfo is None
            else value.astimezone(timezone.utc)
        ).isoformat()
    if isinstance(value, date):
        return value.isoformat()
    return str(value)


def canonical(value):
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=encode
    ).encode()


def capture_data(db, kind, row):
    cutoff = datetime.combine(
        row.period_end_date + timedelta(days=1),
        datetime.min.time(),
        tzinfo=timezone.utc,
    )
    fee = aliased(User)
    ledger = (
        select(
            LedgerEntry.id.label("entry_id"),
            LedgerEntry.pair_id,
            LedgerEntry.account_id,
            LedgerAccount.case_id,
            LedgerAccount.account_type,
            Case.case_number,
            Case.title,
            Case.client_name,
            Case.fee_earner_user_id,
            fee.display_name.label("fee_earner_name"),
            LedgerEntry.direction,
            LedgerEntry.amount_pence,
            LedgerEntry.posted_at,
            LedgerEntry.recognised_at,
            LedgerEntry.transaction_at,
            LedgerEntry.accounting_classification,
            LedgerEntry.bank_evidence_account_id,
            LedgerEntry.bank_evidence_amount_pence,
            LedgerEntry.bank_evidence_at,
            LedgerEntry.description,
            LedgerEntry.reference,
            LedgerEntry.firm_bank_account_id,
        )
        .join(LedgerAccount, LedgerAccount.id == LedgerEntry.account_id)
        .join(Case, Case.id == LedgerAccount.case_id)
        .outerjoin(fee, fee.id == Case.fee_earner_user_id)
        .where(
            LedgerEntry.is_approved.is_(True),
            LedgerEntry.is_anticipated.is_(False),
            ledger_effective_at() < cutoff,
        )
        .order_by(LedgerEntry.id)
    )
    if kind == "bank":
        ledger = ledger.where(
            LedgerAccount.account_type == "client",
            LedgerEntry.firm_bank_account_id == row.firm_bank_account_id,
        )
    model = ClientAccountReconciliation if kind == "firm" else BankReconciliation
    person_ids = [row.prepared_by_user_id, row.approved_by_user_id]
    if kind == 'bank' and row.three_way_json:
        import uuid
        opening = json.loads(row.three_way_json).get('opening')
        if opening and opening.get('verified_by'):
            person_ids.append(uuid.UUID(opening['verified_by']))
    queries = {
        "reconciliation": select(*model.__table__.columns).where(model.id == row.id),
        "ledger": ledger,
        "people": select(User.id, User.display_name, User.email)
        .where(User.id.in_(person_ids))
        .order_by(User.id),
    }
    if kind == "bank":
        queries["bank"] = select(
            FirmBankAccount.id,
            FirmBankAccount.name,
            FirmBankAccount.account_kind,
            FirmBankAccount.sort_code,
            FirmBankAccount.account_number_last4,
        ).where(FirmBankAccount.id == row.firm_bank_account_id)
        queries["statements"] = (
            select(
                *(
                    getattr(BankStatementLine, c)
                    for c in (
                        "id",
                        "statement_date",
                        "amount_pence",
                        "description",
                        "reference",
                        "balance_pence",
                        "matched_pair_id",
                        "ignored",
                        "duplicate_of_id",
                    )
                )
            )
            .where(
                BankStatementLine.firm_bank_account_id == row.firm_bank_account_id,
                BankStatementLine.statement_date <= row.period_end_date,
            )
            .order_by(BankStatementLine.id)
        )
    if kind == "firm":
        queries["firm"] = select(
            FirmSettings.trading_name,
            FirmSettings.registered_company_name,
            FirmSettings.client_bank_account_name,
            FirmSettings.client_bank_sort_code,
            FirmSettings.client_bank_account_number_last4,
            FirmSettings.client_bank_account_number,
        ).where(FirmSettings.id == 1)
    if db.get_bind().dialect.name == "postgresql":
        columns = []
        for name, query in queries.items():
            sub = query.subquery(name + "_rows")
            columns.append(
                select(
                    func.coalesce(
                        func.json_agg(func.row_to_json(sub.table_valued())),
                        literal_column("'[]'::json"),
                    )
                )
                .select_from(sub)
                .scalar_subquery()
                .label(name)
            )
        data = dict(db.execute(select(*columns)).mappings().one())
    else:
        data = {
            name: [dict(r) for r in db.execute(query).mappings()]
            for name, query in queries.items()
        }
    return json.loads(canonical(data))


def firm_report_arguments(data):
    row = data["reconciliation"][0]
    firm = (data["firm"] or [{}])[0]
    people = {p["id"]: (p["display_name"] or p["email"]) for p in data["people"]}
    return dict(
        firm_trading_name=firm.get("trading_name") or "",
        firm_registered_name=firm.get("registered_company_name"),
        **{
            k: firm.get(k)
            for k in (
                "client_bank_account_name",
                "client_bank_sort_code",
                "client_bank_account_number_last4",
                "client_bank_account_number",
            )
        },
        **{
            k: row.get(k)
            for k in (
                "period_end_date",
                "ledger_client_total_pence",
                "ledger_office_total_pence",
                "bank_statement_balance_pence",
                "difference_pence",
                "prepared_at",
                "approved_at",
                "notes",
                "status",
            )
        },
        prepared_by_name=people.get(row["prepared_by_user_id"]),
        approved_by_name=people.get(row["approved_by_user_id"]),
    )


def render_firm_docx(arguments):
    args = dict(arguments)
    if isinstance(args["period_end_date"], str):
        args["period_end_date"] = date.fromisoformat(args["period_end_date"])
    for key in ("prepared_at", "approved_at"):
        if isinstance(args.get(key), str):
            args[key] = datetime.fromisoformat(args[key])
    with tempfile.TemporaryDirectory(prefix="canary-approved-report-") as tmp:
        path = Path(tmp) / "report.docx"
        write_client_account_reconcile_report_docx(path, **args)
        return path.read_bytes()


def render_bank_html(data):
    from html import escape

    row = data["reconciliation"][0]
    if row.get("three_way_json"):
        return render_three_way_html(data)
    bank = (data["bank"] or [{}])[0]
    details = "".join(
        f"<tr><th>{escape(k)}</th><td>{escape(str(v))}</td></tr>"
        for k, v in row.items()
    )
    return (
        '<!doctype html><meta charset="utf-8"><title>Approved bank reconciliation</title>'
        "<h1>Approved bank reconciliation</h1><p>"
        + escape(bank.get("name", ""))
        + "</p><table>"
        + details
        + "</table>"
    ).encode()


def render_three_way_html(data):
    from html import escape
    from decimal import Decimal
    row = data['reconciliation'][0]
    report = json.loads(row['three_way_json'])
    from zoneinfo import ZoneInfo
    money = lambda value: f"{'-' if value < 0 else ''}£{Decimal(abs(value)) / 100:,.2f}"
    def readable_date(value):
        if not value:
            return 'Not recorded'
        if len(str(value)) == 10:
            return date.fromisoformat(str(value)).strftime('%d %b %Y').lstrip('0')
        at = datetime.fromisoformat(str(value))
        if at.tzinfo is None:
            at = at.replace(tzinfo=timezone.utc)
        return at.astimezone(ZoneInfo('Europe/London')).strftime('%d %b %Y, %H:%M %Z').lstrip('0')
    def cell(key, value):
        if key.endswith('_pence'):
            return money(value or 0)
        if isinstance(value, bool):
            return 'Yes' if value else 'No'
        if key == 'date' and value:
            return readable_date(value)
        if key == 'classification' and value:
            return str(value).replace('_', ' ').capitalize()
        return str(value) if value is not None and value != '' else '—'
    people = {p['id']: p['display_name'] or p['email'] for p in data['people']}
    def table(title, rows, columns):
        if not rows:
            return '<h2>' + escape(title) + '</h2><p>None.</p>'
        return '<h2>' + escape(title) + '</h2><table><thead><tr>' + ''.join(
            '<th>' + escape(label) + '</th>' for _, label in columns) + '</tr></thead><tbody>' + ''.join(
            '<tr>' + ''.join('<td>' + escape(cell(key, r.get(key))) + '</td>'
                            for key, _ in columns) + '</tr>' for r in rows) + '</tbody></table>'
    html = '''<!doctype html><html lang="en"><meta charset="utf-8"><title>Three-way client account reconciliation</title>
    <style>body{font:14px sans-serif;margin:30px;color:#17212b}table{border-collapse:collapse;width:100%;margin-bottom:24px}th,td{border:1px solid #aaa;padding:6px;text-align:left}h2{margin-top:24px}@media print{tr{break-inside:avoid}}</style>
    <h1>Three-way client account reconciliation</h1>'''
    bank = report['bank']
    bank_details = [bank['name']]
    if bank.get('sort_code'):
        bank_details.append('Sort code ' + bank['sort_code'])
    if bank.get('last4'):
        bank_details.append('Account ending ' + bank['last4'])
    bank_details.extend([readable_date(report['date']), row['status'].capitalize()])
    html += '<p>' + escape(' · '.join(bank_details)) + '</p>'
    html += '<p>Verified statement reference: ' + escape(report['statement_reference']) + '</p>'
    html += table('Retained statement attachments (included in approval archive)', report.get('statement_evidence', []),
        [('filename', 'File'), ('period_from', 'First imported transaction'), ('period_to', 'Last imported transaction'), ('size_bytes', 'Bytes'), ('sha256', 'SHA-256')])
    html += table('Balances and differences', [dict(label=label, amount_pence=report[key]) for key, label in (
        ('statement_balance_pence', 'Bank statement balance'), ('adjusted_bank_balance_pence', 'Adjusted bank balance'),
        ('cashbook_balance_pence', 'Cashbook balance'), ('client_ledger_total_pence', 'Client ledger total'),
        ('bank_to_cashbook_difference_pence', 'Bank to cashbook difference'),
        ('cashbook_to_ledger_difference_pence', 'Cashbook to ledger difference'))], [('label', 'Component'), ('amount_pence', 'Amount')])
    html += '<p>Cashbook: verified opening balance plus bank-side receipts less payments and recorded book corrections. Internal matter transfers have zero bank movement. Both sides are captured by the same posting workflow; this is not an independently entered cashbook.</p>'
    opening = report.get('opening')
    if opening:
        html += '<p>' + escape(f"Opening {readable_date(opening['date'])}: {money(opening['balance_pence'])}; evidence {opening['reference']}; verified by {people.get(opening['verified_by'], 'Staff member not recorded')} at {readable_date(opening['verified_at'])}") + '</p>'
    continuity = report.get('continuity')
    if continuity:
        html += table('Reconciliation continuity', [continuity], [('date','Previous reconciliation'), ('status','Status'),
            ('reference','Previous statement evidence'), ('statement_balance_pence','Previous bank closing balance'),
            ('cashbook_balance_pence','Previous cashbook closing balance'), ('client_ledger_total_pence','Previous client ledger total'),
            ('period_movement_pence','Subsequent cashbook movements'), ('roll_forward_difference_pence','Continuity difference')])
        html += '<p>' + escape(f"Previous report {continuity['id']}, version {continuity['version']}; evidence SHA-256 {continuity['evidence_sha256']}") + '</p>'
    display = report.get('presentation')
    if display:
        html += '<p>Cashbook opening balance: ' + escape(money(display['opening_balance_pence'])) + '</p>'
        html += table('Cashbook transactions', display['cashbook'], [('date','Date'),('case_number','Matter'),('client_name','Client'),('description','Description'),('reference','Reference'),('classification','Classification'),('amount_pence','Signed amount'),('running_balance_pence','Running balance')])
        html += '<p>Cashbook closing balance: ' + escape(money(display['closing_balance_pence'])) + '</p>'
        html += table('Individual client balances', display['clients'], [('case_number','Matter'),('client_name','Client'),('matter_title','Matter description'),('balance_pence','Balance')])
        html += table('Negative client balances — investigate separately', display['debit_clients'], [('case_number','Matter'),('client_name','Client'),('matter_title','Matter description'),('balance_pence','Debit balance')])
        html += '<p>Credit balances: ' + escape(money(display['credit_total_pence'])) + '; debit balances (not offset against credits): ' + escape(money(display['debit_total_pence'])) + '</p>'
    else:
        html += table('Cashbook transactions', report['cashbook'], [('date','Date'),('case_number','Matter'),('description','Description'),('reference','Reference'),('classification','Classification'),('amount_pence','Signed amount')])
        html += table('Individual client balances', report['clients'], [('case_number','Matter'),('balance_pence','Balance')])
    html += table('Unallocated client balances (firm-wide)', report['unallocated'], [('case_number','Matter'),('balance_pence','Balance')])
    html += table('Outstanding receipts and payments', report['outstanding'], [('date','Date'),('description','Description'),('amount_pence','Signed amount'),('reason','Timing evidence'),('confirmed','Included in adjustment')])
    html += table('Unmatched bank transactions', report['unmatched'], [('date','Date'),('description','Description'),('reference','Reference'),('amount_pence','Signed amount'),('ignored','Ignored in Banking')])
    html += table('Confirmed duplicate imports (excluded, original retained)', report.get('confirmed_duplicates', []), [('id','Duplicate'),('original_id','Original'),('description','Description'),('amount_pence','Amount')])
    html += '<h2>Discrepancies and explanations</h2>' + ('<p>None.</p>' if not report['issues'] else '') + '<ul>' + ''.join('<li>'+escape(issue)+'</li>' for issue in report['issues']) + '</ul><p>'+escape(row.get('notes') or '')+'</p>'
    html += '<p>' + escape(f"Prepared by {people.get(row['prepared_by_user_id'], 'Staff member not recorded')} at {readable_date(row['prepared_at'])}.") + '</p>'
    html += '<p>' + (escape(f"Approved by {people.get(row.get('approved_by_user_id'), 'Staff member not recorded')} at {readable_date(row['approved_at'])}.") if row.get('approved_at') else 'Not yet approved.') + '</p></html>'
    return html.encode()
