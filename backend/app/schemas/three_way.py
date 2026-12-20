import uuid
from datetime import date
from pydantic import BaseModel, Field, field_validator


class Evidence(BaseModel):
    model_config = {'extra': 'forbid'}
    reference: str = Field(min_length=1, max_length=1000)

    @field_validator('reference')
    @classmethod
    def nonblank(cls, value):
        if not value.strip():
            raise ValueError('Evidence reference is required')
        return value.strip()


class OpeningIn(Evidence):
    firm_bank_account_id: uuid.UUID
    as_of: date
    cashbook_balance_pence: int = Field(strict=True, ge=-9007199254740991, le=9007199254740991)
    statement_balance_pence: int = Field(strict=True, ge=-9007199254740991, le=9007199254740991)
    previous_id: uuid.UUID | None = None
    reason: str = Field(min_length=1, max_length=2000)
    outstanding: dict[uuid.UUID, str] = Field(default_factory=dict)

    @field_validator('outstanding')
    @classmethod
    def reasons(cls, value):
        if any(not reason.strip() or len(reason) > 1000 for reason in value.values()):
            raise ValueError('Every outstanding item needs an explanation of at most 1000 characters')
        return value

    @field_validator('reason')
    @classmethod
    def reason_required(cls, value):
        if not value.strip():
            raise ValueError('Verification or correction reason required')
        return value.strip()


class ReportIn(Evidence):
    statement_import_ids: list[uuid.UUID] = Field(default_factory=list, max_length=100)
    evidence_ids: list[uuid.UUID] = Field(default_factory=list, max_length=20)
    firm_bank_account_id: uuid.UUID
    period_end_date: date
    statement_balance_pence: int = Field(strict=True, ge=-9007199254740991, le=9007199254740991)
    timing: dict[uuid.UUID, str] = Field(default_factory=dict)
    notes: str = Field(default='', max_length=4000)
    expected_version: int | None = Field(default=None, ge=0, strict=True)

    @field_validator('timing')
    @classmethod
    def reasons(cls, value):
        return OpeningIn.reasons(value)


class ExactMatchIn(BaseModel):
    model_config = {'extra': 'forbid'}
    line_id: uuid.UUID
    pair_id: uuid.UUID
    expected_version: int = Field(ge=0, strict=True)


class ExactMatchesIn(BaseModel):
    model_config = {'extra': 'forbid'}
    bank_id: uuid.UUID
    as_of: date
    all_imports: bool = False
    import_ids: list[uuid.UUID] = Field(default_factory=list, max_length=100)
    token: str = Field(min_length=64, max_length=64)
    matches: list[ExactMatchIn] = Field(min_length=1, max_length=10000)


class ExactAccountMatchesIn(BaseModel):
    model_config = {'extra': 'forbid'}
    banks: list[ExactMatchesIn] = Field(min_length=1, max_length=100)
