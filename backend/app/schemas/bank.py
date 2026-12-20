"""Pydantic schemas - firm bank accounts, statement recon, EOM, Xero, journals."""
from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator

PaymentMethod = Literal[
    "faster_payments",
    "bacs",
    "chaps",
    "cheque",
    "card",
    "journal",
    "other",
]
BankAccountKind = Literal["client", "office"]


class FirmBankAccountOut(BaseModel):
    id: uuid.UUID
    name: str
    account_kind: BankAccountKind
    sort_code: str | None = None
    account_number: str | None = None
    account_number_last4: str | None = None
    is_active: bool
    is_default: bool
    created_at: datetime
    updated_at: datetime


class FirmBankAccountCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    account_kind: BankAccountKind = "client"
    sort_code: str | None = Field(default=None, max_length=16)
    account_number: str | None = Field(default=None, max_length=32)
    is_default: bool = False
    is_active: bool = True

    model_config = {"extra": "forbid"}


class FirmBankAccountUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    sort_code: str | None = Field(default=None, max_length=16)
    account_number: str | None = Field(default=None, max_length=32)
    is_default: bool | None = None
    is_active: bool | None = None

    model_config = {"extra": "forbid"}


class BankStatementLineOut(BaseModel):
    duplicate_of_id: uuid.UUID | None = None
    version: int
    id: uuid.UUID
    import_id: uuid.UUID
    firm_bank_account_id: uuid.UUID
    statement_date: date
    amount_pence: int
    description: str
    reference: str | None = None
    balance_pence: int | None = None
    matched_pair_id: uuid.UUID | None = None
    matched_at: datetime | None = None
    ignored: bool = False


class BankStatementImportOut(BaseModel):
    warnings: list[str] = Field(default_factory=list)
    id: uuid.UUID
    firm_bank_account_id: uuid.UUID
    filename: str | None = None
    imported_at: datetime
    line_count: int
    lines: list[BankStatementLineOut] = Field(default_factory=list)


class BankVersionIn(BaseModel):
    expected_version: int = Field(ge=0, strict=True)
    model_config = {"extra": "forbid"}


class BankCorrectionIn(BankVersionIn):
    reason: str = Field(min_length=1, max_length=1000)


class BankRestoreIn(BankCorrectionIn):
    event_id: uuid.UUID


class BankStatementMatchIn(BankVersionIn):
    ledger_pair_id: uuid.UUID

    model_config = {"extra": "forbid"}


class UnpresentedLedgerLegOut(BaseModel):
    transaction_date: date | None = None
    recognised_at: datetime | None = None
    pair_id: uuid.UUID
    case_id: uuid.UUID
    case_number: str | None = None
    posted_at: datetime
    amount_pence: int
    direction: Literal["debit", "credit"]
    description: str
    reference: str | None = None
    payment_method: str | None = None


class BankReconciliationOut(BaseModel):
    version: int
    id: uuid.UUID
    firm_bank_account_id: uuid.UUID
    period_end_date: date
    statement_balance_pence: int
    ledger_total_pence: int
    unpresented_total_pence: int
    unmatched_statement_total_pence: int
    difference_pence: int
    status: str
    notes: str | None = None
    prepared_at: datetime
    approved_at: datetime | None = None


class BankReconciliationCreate(BaseModel):
    firm_bank_account_id: uuid.UUID
    period_end_date: date
    statement_balance_pence: int
    notes: str | None = Field(default=None, max_length=4000)

    model_config = {"extra": "forbid"}


class BankReconciliationUpdate(BankVersionIn):
    statement_balance_pence: int | None = None
    notes: str | None = Field(default=None, max_length=4000)

    model_config = {"extra": "forbid"}


class ClientAccountEomOut(BaseModel):
    id: uuid.UUID
    firm_bank_account_id: uuid.UUID
    period_end_date: date
    generated_at: datetime
    filename: str
    notes: str | None = None


class ClientAccountEomCreate(BaseModel):
    firm_bank_account_id: uuid.UUID
    period_end_date: date
    notes: str | None = Field(default=None, max_length=4000)

    model_config = {"extra": "forbid"}


class InvoiceAllocationIn(BaseModel):
    idempotency_key: uuid.UUID | None = None
    ledger_pair_id: uuid.UUID
    amount_pence: int = Field(gt=0, le=2147483647, strict=True)
    notes: str | None = Field(default=None, max_length=2000)

    model_config = {"extra": "forbid"}


class InvoiceAllocationReversalIn(BaseModel):
    idempotency_key: uuid.UUID
    reason: str = Field(min_length=1, max_length=2000)
    model_config = {"extra": "forbid"}


class InvoiceAllocationReversalOut(BaseModel):
    id: uuid.UUID
    allocation_id: uuid.UUID
    actor_user_id: uuid.UUID
    reason: str
    reversed_at: datetime
    model_config = {"from_attributes": True}


class InvoiceAllocationOut(BaseModel):
    reversal: InvoiceAllocationReversalOut | None = None
    id: uuid.UUID
    invoice_id: uuid.UUID
    ledger_pair_id: uuid.UUID
    amount_pence: int
    allocated_at: datetime
    notes: str | None = None


class InterMatterJournalCreate(BaseModel):
    idempotency_key: uuid.UUID | None = None
    from_case_id: uuid.UUID
    to_case_id: uuid.UUID
    amount_pence: int = Field(gt=0, le=2147483647, strict=True)
    description: str = Field(min_length=1, max_length=500)
    firm_bank_account_id: uuid.UUID | None = None
    reference: str | None = Field(default=None, max_length=200)

    model_config = {"extra": "forbid"}

    @model_validator(mode="after")
    def distinct_matters(self) -> InterMatterJournalCreate:
        if self.from_case_id == self.to_case_id:
            raise ValueError("from_case_id and to_case_id must differ")
        return self


class InterMatterJournalOut(BaseModel):
    id: uuid.UUID
    from_case_id: uuid.UUID
    to_case_id: uuid.UUID
    firm_bank_account_id: uuid.UUID | None = None
    amount_pence: int
    description: str
    from_pair_id: uuid.UUID
    to_pair_id: uuid.UUID
    created_at: datetime


class XeroSettingsOut(BaseModel):
    enabled: bool
    tenant_name: str | None = None
    office_income_code: str | None = None
    office_bank_code: str | None = None
    vat_code: str | None = None
    disbursement_code: str | None = None


class XeroSettingsUpdate(BaseModel):
    enabled: bool | None = None
    tenant_name: str | None = Field(default=None, max_length=200)
    office_income_code: str | None = Field(default=None, max_length=64)
    office_bank_code: str | None = Field(default=None, max_length=64)
    vat_code: str | None = Field(default=None, max_length=64)
    disbursement_code: str | None = Field(default=None, max_length=64)

    model_config = {"extra": "forbid"}


class XeroExportCreate(BaseModel):
    period_from: date
    period_to: date

    model_config = {"extra": "forbid"}


class XeroExportOut(BaseModel):
    id: uuid.UUID
    period_from: date
    period_to: date
    generated_at: datetime
    filename: str
    row_count: int


class BankDuplicateIn(BankCorrectionIn):
    original_line_id: uuid.UUID
