"""Shared in-memory DB helpers for ledger and invoice tests."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import JSON, create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session, sessionmaker

from app.models import (
    AuditEvent,
    AccountReconciliationDocument,
    AccountInvoiceDocument,
    FinancialReportSnapshot,
    DocumentOperation,
    NotificationOutbox,
    NotificationAttempt,
    BankStatementImport,
    BankStatementLine,
    BankReconciliation,
    BankOpeningBalance,
    BankStatementEvidence,
    ClientAccountReconciliation,
    DocumentRecovery,
    LedgerOperation,
    InterMatterJournal,
    InvoiceAllocationReversal,
    Base,
    Case,
    CaseAccessRule,
    CaseInvoice,
    CaseInvoiceAllocation,
    CaseInvoiceLine,
    CaseStatus,
    CaseTimeEntry,
    File,
    FirmBankAccount,
    FirmSettings,
    InvoiceSeq,
    LedgerAccount,
    LedgerEntry,
    Precedent,
    User,
    UserPermissionCategory,
    UserRole,
)


def ledger_test_session(*, opening_ready=False) -> Session:
    """SQLite session with ledger, invoice, and audit tables."""
    engine = create_engine("sqlite+pysqlite:///:memory:")

    from sqlalchemy import Uuid
    from sqlalchemy.dialects.postgresql import UUID

    patched: list[tuple[object, object]] = []
    for table in Base.metadata.tables.values():
        for column in table.columns:
            if isinstance(column.type, JSONB):
                patched.append((column, column.type))
                column.type = JSON()
            elif isinstance(column.type, UUID):
                # SQLite gives a UUID declaration numeric affinity; rare hex IDs
                # resembling scientific notation otherwise return floats.
                patched.append((column, column.type))
                column.type = Uuid(as_uuid=True)

    tables = (
        UserPermissionCategory.__table__,
        User.__table__,
        Case.__table__,
        CaseAccessRule.__table__,
        FirmBankAccount.__table__,
        BankStatementImport.__table__,
        BankStatementLine.__table__,
        BankReconciliation.__table__,
        BankOpeningBalance.__table__,
        BankStatementEvidence.__table__,
        ClientAccountReconciliation.__table__,
        LedgerAccount.__table__,
        LedgerEntry.__table__,
        InvoiceSeq.__table__,
        CaseInvoice.__table__,
        CaseInvoiceLine.__table__,
        CaseInvoiceAllocation.__table__,
        InvoiceAllocationReversal.__table__,
        CaseTimeEntry.__table__,
        File.__table__,
        Precedent.__table__,
        FirmSettings.__table__,
        AuditEvent.__table__,
        AccountReconciliationDocument.__table__,
        AccountInvoiceDocument.__table__,
        FinancialReportSnapshot.__table__,
        DocumentOperation.__table__,
        NotificationOutbox.__table__,
        NotificationAttempt.__table__,
        DocumentRecovery.__table__,
        LedgerOperation.__table__,
        InterMatterJournal.__table__,
    )
    try:
        for table in tables:
            table.create(engine)
    finally:
        for column, original in patched:
            column.type = original

    db = sessionmaker(bind=engine)()
    if opening_ready:
        actor = add_user(db, email='opening-fixture@example.test')
        bank = FirmBankAccount(name='Configured fixture client bank',account_kind='client',is_active=True,is_default=True)
        db.add(bank); db.flush()
        ready_bank(db, bank, actor)
        db.commit()
    return db


def add_user(
    db: Session,
    *,
    role: UserRole = UserRole.admin,
    permission_category_id: uuid.UUID | None = None,
    email: str | None = None,
) -> User:
    uid = uuid.uuid4()
    row = User(
        id=uid,
        email=email or f"user-{uid.hex[:8]}@example.com",
        password_hash="x",
        display_name="Test User",
        initials=f"U{uid.hex[:11].upper()}",
        role=role,
        permission_category_id=permission_category_id,
        created_at=datetime.utcnow(),
        updated_at=datetime.utcnow(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def add_cashier_category(db: Session) -> UserPermissionCategory:
    row = UserPermissionCategory(
        id=uuid.uuid4(),
        name="Cashier",
        perm_fee_earner=False,
        perm_post_client=True,
        perm_post_office=True,
        perm_post_anticipated=False,
        perm_approve_payments=True,
        perm_approve_invoices=True,
        perm_admin=False,
        created_at=datetime.utcnow(),
        updated_at=datetime.utcnow(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def add_fee_earner_category(db: Session) -> UserPermissionCategory:
    row = UserPermissionCategory(
        id=uuid.uuid4(),
        name="Fee earner",
        perm_fee_earner=True,
        perm_post_client=False,
        perm_post_office=False,
        perm_post_anticipated=True,
        perm_approve_payments=False,
        perm_approve_invoices=False,
        perm_admin=False,
        created_at=datetime.utcnow(),
        updated_at=datetime.utcnow(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def add_payment_approver_category(db: Session) -> UserPermissionCategory:
    row = UserPermissionCategory(
        id=uuid.uuid4(),
        name="Payment approver",
        perm_fee_earner=False,
        perm_post_client=True,
        perm_post_office=True,
        perm_post_anticipated=False,
        perm_approve_payments=True,
        perm_approve_invoices=False,
        perm_admin=False,
        created_at=datetime.utcnow(),
        updated_at=datetime.utcnow(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def add_invoice_approver_category(db: Session) -> UserPermissionCategory:
    row = UserPermissionCategory(
        id=uuid.uuid4(),
        name="Invoice approver",
        perm_fee_earner=False,
        perm_post_client=False,
        perm_post_office=False,
        perm_post_anticipated=False,
        perm_approve_payments=False,
        perm_approve_invoices=True,
        perm_admin=False,
        created_at=datetime.utcnow(),
        updated_at=datetime.utcnow(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def add_case(db: Session, *, fee_earner_user_id: uuid.UUID, status: CaseStatus = CaseStatus.open) -> Case:
    case_id = uuid.uuid4()
    row = Case(
        id=case_id,
        case_number=f"TST/{case_id.hex}",
        title="Ledger test matter",
        fee_earner_user_id=fee_earner_user_id,
        created_by=fee_earner_user_id,
        status=status,
        created_at=datetime.utcnow(),
        updated_at=datetime.utcnow(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def ready_bank(db, bank, actor):
    """Explicit zero opening fixture for tests of already-configured accounting.

    Production verification is tested separately with statement evidence and schedule
    checks. This historical fixture must never be used to initialise a deployment.
    """
    import json
    from datetime import date, timezone
    from sqlalchemy import select
    old=db.scalar(select(BankOpeningBalance).where(BankOpeningBalance.firm_bank_account_id==bank.id))
    if old:return old
    row=BankOpeningBalance(firm_bank_account_id=bank.id,as_of=date(1900,1,1),cashbook_balance_pence=0,statement_balance_pence=0,
        evidence_json=json.dumps(dict(reference='Synthetic configured fixture',reason='Explicit test setup',clients=[],outstanding=[],statement_ids=[],statement_evidence=[])),
        verified_by_user_id=actor.id,verified_at=datetime(1900,1,2,tzinfo=timezone.utc))
    db.add(row);db.flush();return row


def configured_accounts(db, actor):
    """Represent an operational installation in both SQLite and PG fixtures."""
    from sqlalchemy import select
    bank=db.scalar(select(FirmBankAccount).where(FirmBankAccount.account_kind=='client',FirmBankAccount.is_default.is_(True)))
    if bank is None:
        bank=FirmBankAccount(name='Configured integration client bank',account_kind='client',is_active=True,is_default=True)
        db.add(bank);db.flush()
    ready_bank(db,bank,actor)
    return bank
