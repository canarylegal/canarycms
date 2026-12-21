"""Opening readiness and a read-only index over retained accounting evidence."""
import hashlib
import json
import uuid
from datetime import datetime, timezone
from fastapi import HTTPException
from sqlalchemy import select, or_
from sqlalchemy.orm import defer
from app.models import (FirmBankAccount,BankOpeningBalance,BankStatementEvidence,BankStatementImport,BankReconciliation,ClientAccountReconciliation,FinancialReportSnapshot,AccountReconciliationDocument)
from app.bank_integrity import require_banking
from app.three_way_service import latest_opening,require_three_way_access,schedule,authorise_report
from app.permission_checks import user_may_run_reports,user_may_approve_reconciliations,user_may_post_client
from app.admin_access import user_effective_admin
from app.accounting_dates import accounting_today
from app.deps import require_case_access

def setup_status(db,actor):
    require_banking(actor,db)
    banks=[]
    for bank in db.scalars(select(FirmBankAccount).order_by(FirmBankAccount.account_kind,FirmBankAccount.name)):
        opening=latest_opening(db,bank.id) if bank.account_kind=='client' else None
        prior=db.scalar(select(BankReconciliation).where(BankReconciliation.firm_bank_account_id==bank.id,BankReconciliation.status=='approved').order_by(BankReconciliation.period_end_date.desc()).limit(1))
        state='not_required' if bank.account_kind!='client' else 'ready' if opening and opening.as_of<=accounting_today() else 'needs_opening'
        banks.append(dict(id=str(bank.id),name=bank.name,kind=bank.account_kind,active=bank.is_active,default=bank.is_default,last4=bank.account_number_last4,sort_code=bank.sort_code,state=state,opening_date=str(opening.as_of) if opening else None,opening_id=str(opening.id) if opening else None,last_approved=str(prior.period_end_date) if prior else None))
    pending=[b for b in banks if b['kind']=='client' and b['active'] and b['state']=='needs_opening']
    initial_setup_required=not any(b['kind']=='client' and b['state']=='ready' for b in banks)
    return dict(can_migrate=user_may_run_reports(actor,db) and user_may_approve_reconciliations(actor,db) and user_may_post_client(actor,db),banks=banks,initial_setup_required=initial_setup_required,needs_setup=initial_setup_required or bool(pending),can_manage=user_effective_admin(actor,db),can_prepare=user_may_run_reports(actor,db),can_verify=user_may_run_reports(actor,db) and user_may_approve_reconciliations(actor,db))

def authorise_bank(db,actor,bank_id,at=None):
    require_three_way_access(actor,db)
    schedule(db,bank_id,at or accounting_today(),actor)

def authorise_record(db,actor,record):
    if record.get('firm_bank_account_id'):
        from datetime import date
        authorise_bank(db,actor,uuid.UUID(record['firm_bank_account_id']),date.fromisoformat(record['period_end_date']))
    else:
        from datetime import date
        from app.three_way_service import ledger_rows
        for _,_,matter in ledger_rows(db,date.fromisoformat(record['period_end_date'])):require_case_access(matter.id,actor,db)
    def cases(value):
        if isinstance(value,dict):
            if value.get('case_id'):require_case_access(uuid.UUID(str(value['case_id'])),actor,db)
            for v in value.values():cases(v)
        elif isinstance(value,list):
            for v in value:cases(v)
    for key in ('three_way_json','preparation_json','evidence_json'):
        if record.get(key):cases(json.loads(record[key]))

def document_rows(db,actor,bank_id=None):
    require_banking(actor,db)
    banks={str(b.id):b.name for b in db.scalars(select(FirmBankAccount))}
    result=[]
    def add(kind,row,title,date,bank=None,status='',download=True):
        if bank_id and str(bank or '')!=str(bank_id):return
        result.append(dict(id=f'{kind}:{row.id}',kind=kind,title=title,bank_id=str(bank) if bank else None,bank_name=banks.get(str(bank),'All client bank accounts'),date=str(date)[:10] if date else '',status=status,download=download))
    from app.models import AccountInvoiceDocument, CaseInvoice, Case
    archived=set()
    if bank_id is None:
        for doc, inv, matter in db.execute(select(AccountInvoiceDocument,CaseInvoice,Case).join(CaseInvoice,CaseInvoice.id==AccountInvoiceDocument.invoice_id).join(Case,Case.id==AccountInvoiceDocument.case_id).options(defer(AccountInvoiceDocument.content))):
            try:require_case_access(matter.id,actor,db)
            except HTTPException as error:
                if error.status_code in (403,404):continue
                raise
            archived.add(inv.id)
            label='Approved original' if doc.provenance=='approval_original' else 'Legacy saved copy; approval original not verified'
            result.append(dict(id=f'invoice:{doc.id}',kind='invoice',title=doc.filename,bank_id=None,bank_name='—',date=str(doc.approved_at)[:10],status=f'{label} · {inv.status}',download=True,case_id=str(matter.id),case_number=matter.case_number,retained_at=doc.retained_at.isoformat()))
        for inv,matter in db.execute(select(CaseInvoice,Case).join(Case,Case.id==CaseInvoice.case_id).where(or_(CaseInvoice.approved_at.is_not(None),CaseInvoice.status=='approved'))):
            if inv.id in archived:continue
            try:require_case_access(matter.id,actor,db)
            except HTTPException as error:
                if error.status_code in (403,404):continue
                raise
            result.append(dict(id=f'invoice_missing:{inv.id}',kind='invoice',title=f'Invoice {inv.invoice_number}',bank_id=None,bank_name='—',date=str(inv.approved_at)[:10] if inv.approved_at else '',status=f'Original not retained · {inv.status}',download=False,case_id=str(matter.id),case_number=matter.case_number))
    if not user_may_run_reports(actor,db):
        return sorted(result,key=lambda row:(row['date'],row['id']),reverse=True)
    for r in db.scalars(select(BankStatementEvidence).options(defer(BankStatementEvidence.content))):
        add('statement',r,r.filename,r.uploaded_at,r.firm_bank_account_id,'Retained original')
    for r in db.scalars(select(BankOpeningBalance)):
        add('opening',r,f'Verified opening reconciliation · {banks.get(str(r.firm_bank_account_id), "Client bank")} · {r.as_of:%d/%m/%Y}',r.as_of,r.firm_bank_account_id,'Verified')
        if result and result[-1]['id']==f'opening:{r.id}':result[-1].update(group_id=f'opening:{r.firm_bank_account_id}',retained_at=r.verified_at.isoformat())
    for r in db.scalars(select(AccountReconciliationDocument).options(defer(AccountReconciliationDocument.record_json))):
        add('record',r,f'Reconciliation · {r.bank_name} · {r.period_end_date:%d/%m/%Y}',r.period_end_date,r.bank_id,r.status)
        if result and result[-1]['id']==f'record:{r.id}':result[-1].update(bank_name=r.bank_name,retained_at=r.created_at.isoformat(),group_id=f'record:{r.source_kind}:{r.source_id}')
    for r in db.scalars(select(FinancialReportSnapshot).options(defer(FinancialReportSnapshot.archive_bytes))):
        manifest=json.loads(r.manifest_json)
        add('approval',r,f'Approved reconciliation archive · version {r.version}',manifest.get('period_end_date'),manifest.get('filters',{}).get('bank_id'),'Approved archive')
        if result and result[-1]['id']==f'approval:{r.id}':result[-1].update(group_id=f'approval:{r.source_kind}:{r.source_id}',retained_at=r.created_at.isoformat())
    # Do not pretend missing historical originals have been retained.
    retained={(r.firm_bank_account_id,r.sha256) for r in db.scalars(select(BankStatementEvidence).options(defer(BankStatementEvidence.content)))}
    for r in db.scalars(select(BankStatementImport)):
        if (r.firm_bank_account_id,r.content_sha256) not in retained:add('missing_original',r,r.filename or 'Historical statement import',r.imported_at,r.firm_bank_account_id,'Original not retained',False)
    return sorted(result,key=lambda r:(r['date'],r.get('retained_at',''),r['id']),reverse=True)

def document_content(db,actor,identity):
    require_banking(actor,db)
    try:kind,raw=identity.split(':',1);identity=uuid.UUID(raw)
    except (ValueError,AttributeError):raise HTTPException(404,'Document not found')
    if kind=='invoice':
        from app.models import AccountInvoiceDocument
        from app.invoice_archive import checked_invoice_content
        row=db.get(AccountInvoiceDocument,identity)
        if row is None:raise HTTPException(404,'Document not found')
        require_case_access(row.case_id,actor,db)
        return checked_invoice_content(row),'application/vnd.openxmlformats-officedocument.wordprocessingml.document',row.filename
    require_three_way_access(actor,db)
    models={'statement':BankStatementEvidence,'opening':BankOpeningBalance,'record':AccountReconciliationDocument,'approval':FinancialReportSnapshot,'missing_original':BankStatementImport}
    row=db.get(models[kind],identity) if kind in models else None
    if row is None:raise HTTPException(404,'Document not found')
    if kind=='approval':
        from app.financial_report_snapshots import authorized_artifact
        authorized_artifact(db,row,actor)
        return bytes(row.archive_bytes),'application/zip',f'reconciliation-{row.source_id}-v{row.version}.zip'
    if kind=='record':
        body=row.record_json.encode()
        if hashlib.sha256(body).hexdigest()!=row.sha256:raise HTTPException(409,'Retained document failed integrity verification')
        authorise_record(db,actor,json.loads(row.record_json))
        return body,'application/json',f'reconciliation-{row.source_id}-{row.id}.json'
    authorise_bank(db,actor,row.firm_bank_account_id,getattr(row,'as_of',None))
    if kind=='statement':
        from app.statement_evidence_service import checked_content
        return checked_content(row),row.content_type,row.filename
    if kind=='opening':
        record={c.name:getattr(row,c.name) for c in row.__table__.columns}
        authorise_record(db,actor,{'firm_bank_account_id':str(row.firm_bank_account_id),'period_end_date':str(row.as_of),'evidence_json':row.evidence_json})
        return json.dumps(record,default=str,sort_keys=True).encode(),'application/json',f'opening-{row.id}.json'
    raise HTTPException(404,'This historical import has no retained original file')


def group_documents(rows):
    """Presentation only: group retained versions without changing any originals."""
    groups={}
    for row in rows:
        groups.setdefault(row.get('group_id',row['id']),[]).append(row)
    result=[]
    for versions in groups.values():
        versions=sorted(versions,key=lambda r:(r.get('retained_at',''),r['id']))
        labelled=[{**row,'version':row.get('version',n+1)} for n,row in enumerate(versions)]
        result.append({**labelled[-1],'versions':list(reversed(labelled)),'version_count':len(labelled)})
    return sorted(result,key=lambda r:(r['date'],r.get('retained_at',''),r['id']),reverse=True)


def document_preview(db,actor,identity):
    # Reuse download authorisation and integrity verification; never recalculate
    # a saved report using today's ledger or silently upgrade a legacy report.
    body,content_type,_=document_content(db,actor,identity)
    if content_type=='application/json':
        record=json.loads(body)
    elif identity.startswith('approval:'):
        from io import BytesIO
        from zipfile import ZipFile
        with ZipFile(BytesIO(body)) as archive:
            record=json.loads(archive.read('data.json'))
    else:
        raise HTTPException(422,'Preview is available for reconciliation records; download the retained original for other documents')
    return dict(record=record)
