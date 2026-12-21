"""Retained report versions, separate from editable reconciliation working records."""
import hashlib
import json
import uuid
from datetime import date, datetime, timezone
from enum import Enum
from sqlalchemy import Date, DateTime, String, Text, event, inspect, insert
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column
from app.db import Base

class AccountReconciliationDocument(Base):
    __tablename__ = 'account_reconciliation_document'
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    source_kind: Mapped[str] = mapped_column(String(16), nullable=False)
    source_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    bank_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    bank_name: Mapped[str] = mapped_column(String(300), nullable=False)
    period_end_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    record_json: Mapped[str] = mapped_column(Text, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=lambda:datetime.now(timezone.utc))

def immutable(mapper, connection, target):
    raise ValueError('Retained accounting documents are immutable; append a new version')

def capture(mapper, connection, target):
    # PostgreSQL captures all writes, including SQL, in the migration's trigger.
    if connection.dialect.name == 'postgresql':
        return
    from app.models import BankReconciliation, FirmBankAccount
    from sqlalchemy import select
    values={c.key:getattr(target,c.key) for c in inspect(target).mapper.column_attrs}
    body=json.dumps(values,sort_keys=True,default=lambda v:v.value if isinstance(v,Enum) else str(v))
    bank_id=target.firm_bank_account_id if isinstance(target,BankReconciliation) else None
    name=connection.scalar(select(FirmBankAccount.name).where(FirmBankAccount.id==bank_id)) if bank_id else 'All client bank accounts'
    connection.execute(insert(AccountReconciliationDocument).values(id=uuid.uuid4(),source_kind='bank' if bank_id else 'firm',source_id=target.id,bank_id=bank_id,bank_name=name or 'Bank account',period_end_date=target.period_end_date,status=str(getattr(target.status,'value',target.status)),record_json=body,sha256=hashlib.sha256(body.encode()).hexdigest(),created_at=datetime.now(timezone.utc)))

def register_guards():
    from app.models import BankReconciliation, ClientAccountReconciliation, BankOpeningBalance, BankStatementEvidence, FinancialReportSnapshot
    from app.models.invoice_document import AccountInvoiceDocument
    for model in (AccountInvoiceDocument,AccountReconciliationDocument,BankOpeningBalance,BankStatementEvidence,FinancialReportSnapshot):
        event.listen(model,'before_update',immutable)
        event.listen(model,'before_delete',immutable)
    for model in (BankReconciliation,ClientAccountReconciliation):
        event.listen(model,'after_insert',capture)
        event.listen(model,'after_update',capture)
