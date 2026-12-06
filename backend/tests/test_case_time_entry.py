"""Case time entry validation."""

from datetime import date, datetime

import pytest
from fastapi import HTTPException
from sqlalchemy import JSON, create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import sessionmaker

from app.case_time_service import (
    resolve_time_entry_user_id,
    time_entry_out,
    time_entry_value_pence,
    validate_duration_minutes,
)
from app.matter_support import replace_case_support
from app.models import Base, Case, CaseSupportMember, CaseTimeEntry, CaseTimeEntryStatus, User, UserRole


def test_validate_duration_minutes_requires_six_minute_units() -> None:
    validate_duration_minutes(6)
    validate_duration_minutes(12)
    with pytest.raises(HTTPException):
        validate_duration_minutes(5)
    with pytest.raises(HTTPException):
        validate_duration_minutes(7)


def test_time_entry_value_pence() -> None:
    assert time_entry_value_pence(60, 30000) == 30000
    assert time_entry_value_pence(12, 30000) == 6000
    assert time_entry_value_pence(12, None) is None
    assert time_entry_value_pence(12, 0) is None


def test_support_can_record_time_for_people_on_the_file(tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'time.db'}")
    tables = [model.__table__ for model in (User, Case, CaseSupportMember)]
    swapped = [(column, column.type) for table in tables for column in table.columns if isinstance(column.type, JSONB)]
    try:
        for column, _ in swapped:
            column.type = JSON()
        Base.metadata.create_all(engine, tables=tables)
    finally:
        for column, original in swapped:
            column.type = original

    sessions = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with sessions.begin() as db:
        earner = User(email="earner@example.com", password_hash="fixture", display_name="Earner", initials="FE", role=UserRole.user, is_active=True)
        support = User(email="support@example.com", password_hash="fixture", display_name="Support", initials="SU", role=UserRole.user, is_active=True)
        other = User(email="other@example.com", password_hash="fixture", display_name="Other support", initials="OS", role=UserRole.user, is_active=True)
        outsider = User(email="outsider@example.com", password_hash="fixture", display_name="Outsider", initials="OU", role=UserRole.user, is_active=True)
        admin = User(email="admin@example.com", password_hash="fixture", display_name="Admin", initials="AD", role=UserRole.admin, is_active=True)
        db.add_all([earner, support, other, outsider, admin])
        db.flush()
        case = Case(case_number="000099", title="Support matter", fee_earner_user_id=earner.id, created_by=earner.id)
        db.add(case)
        db.flush()
        replace_case_support(db, case, [support.id, other.id], strict=True)
        earner_id, support_id, other_id, outsider_id, admin_id, case_id = (
            earner.id, support.id, other.id, outsider.id, admin.id, case.id,
        )

    with sessions() as db:
        case = db.get(Case, case_id)
        support_user = db.get(User, support_id)
        earner = db.get(User, earner_id)
        admin = db.get(User, admin_id)
        assert resolve_time_entry_user_id(payload_user_id=earner_id, actor=support_user, case=case, db=db) == earner_id
        assert resolve_time_entry_user_id(payload_user_id=other_id, actor=support_user, case=case, db=db) == other_id
        assert resolve_time_entry_user_id(payload_user_id=None, actor=support_user, case=case, db=db) == support_id
        with pytest.raises(HTTPException) as denied:
            resolve_time_entry_user_id(payload_user_id=outsider_id, actor=support_user, case=case, db=db)
        assert denied.value.status_code == 403
        with pytest.raises(HTTPException) as fee_denied:
            resolve_time_entry_user_id(payload_user_id=support_id, actor=earner, case=case, db=db)
        assert fee_denied.value.status_code == 403
        assert resolve_time_entry_user_id(payload_user_id=outsider_id, actor=admin, case=case, db=db) == outsider_id

        now = datetime.utcnow()
        entry = CaseTimeEntry(
            case_id=case_id,
            user_id=earner_id,
            created_by_user_id=support_id,
            work_date=date.today(),
            duration_minutes=6,
            description="Attendance",
            status=CaseTimeEntryStatus.unbilled,
            non_billable=False,
            created_at=now,
            updated_at=now,
        )
        shown = time_entry_out(entry, db)
        assert shown["user_display_name"] == "Earner"
        assert shown["created_by_user_id"] == support_id
        assert shown["created_by_display_name"] == "Support"
