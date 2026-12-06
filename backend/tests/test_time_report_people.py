"""WIP and time recorded can include support who are not fee earners."""

import pytest
from fastapi import HTTPException
from sqlalchemy import JSON, create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import sessionmaker

from app.models import Base, Case, CaseSupportMember, User, UserPermissionCategory, UserRole
from app.reports_service import enforce_time_report_user_ids, list_time_report_users


def test_time_reports_include_support_and_refuse_everyone_else(tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'people.db'}")
    tables = [model.__table__ for model in (User, UserPermissionCategory, Case, CaseSupportMember)]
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
        fee_category = UserPermissionCategory(name="Fee earner", perm_fee_earner=True)
        db.add(fee_category)
        db.flush()
        admin = User(
            email="admin@example.com", password_hash="fixture", display_name="Admin", initials="AD",
            role=UserRole.admin, is_active=True,
        )
        earner = User(
            email="earner@example.com", password_hash="fixture", display_name="Earner", initials="FE",
            role=UserRole.user, is_active=True, permission_category_id=fee_category.id,
        )
        support = User(
            email="support@example.com", password_hash="fixture", display_name="Support", initials="SU",
            role=UserRole.user, is_active=True,
        )
        outsider = User(
            email="outsider@example.com", password_hash="fixture", display_name="Outsider", initials="OU",
            role=UserRole.user, is_active=True,
        )
        db.add_all([admin, earner, support, outsider])
        db.flush()
        case = Case(case_number="000301", title="Supported", fee_earner_user_id=earner.id, created_by=earner.id)
        db.add(case)
        db.flush()
        db.add(CaseSupportMember(case_id=case.id, user_id=support.id, position=1))
        admin_id, earner_id, support_id, outsider_id = admin.id, earner.id, support.id, outsider.id

    with sessions() as db:
        admin = db.get(User, admin_id)
        earner = db.get(User, earner_id)
        listed = [row.id for row in list_time_report_users(admin, db)]
        assert support_id in listed
        assert earner_id in listed
        assert outsider_id not in listed
        assert list_time_report_users(earner, db) == [earner]
        assert enforce_time_report_user_ids(admin, db, [support_id, earner_id]) == [support_id, earner_id]
        with pytest.raises(HTTPException) as refused:
            enforce_time_report_user_ids(admin, db, [outsider_id])
        assert refused.value.status_code == 400
        with pytest.raises(HTTPException) as limited:
            enforce_time_report_user_ids(earner, db, [support_id])
        assert limited.value.status_code == 403
