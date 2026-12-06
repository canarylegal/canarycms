"""A tracked event keeps its task with the fee earner or support it was given to."""

from datetime import date

from sqlalchemy import JSON, create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import sessionmaker

from app.event_tracked_tasks import sync_tracked_case_event_task
from app.models import Base, Case, CaseEvent, CaseSupportMember, CaseTask, User, UserRole


def test_saving_an_event_keeps_support_assignee_until_they_leave_the_file(tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'event-task.db'}")
    tables = [model.__table__ for model in (User, Case, CaseEvent, CaseTask, CaseSupportMember)]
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
        earner = User(
            email="earner@example.com", password_hash="fixture", display_name="Earner", initials="FE",
            role=UserRole.user, is_active=True,
        )
        support = User(
            email="support@example.com", password_hash="fixture", display_name="Support", initials="SU",
            role=UserRole.user, is_active=True,
        )
        outsider = User(
            email="outsider@example.com", password_hash="fixture", display_name="Outsider", initials="OU",
            role=UserRole.user, is_active=True,
        )
        db.add_all([earner, support, outsider])
        db.flush()
        case = Case(case_number="000401", title="Exchange", fee_earner_user_id=earner.id, created_by=earner.id)
        db.add(case)
        db.flush()
        db.add(CaseSupportMember(case_id=case.id, user_id=support.id, position=1))
        event = CaseEvent(
            case_id=case.id, name="Exchange", event_date=date(2026, 12, 20), track_in_calendar=True,
        )
        db.add(event)
        db.flush()
        sync_tracked_case_event_task(db, case=case, case_event=event, actor_user_id=earner.id)
        db.flush()
        task = db.query(CaseTask).filter(CaseTask.case_event_id == event.id).one()
        assert task.assigned_to_user_id == earner.id
        task.assigned_to_user_id = support.id
        event.name = "Exchange of contracts"
        sync_tracked_case_event_task(db, case=case, case_event=event, actor_user_id=earner.id)
        assert task.assigned_to_user_id == support.id
        assert task.title.startswith("Case event: Exchange of contracts")

        task.assigned_to_user_id = outsider.id
        sync_tracked_case_event_task(db, case=case, case_event=event, actor_user_id=earner.id)
        assert task.assigned_to_user_id == earner.id

        task.assigned_to_user_id = support.id
        db.delete(db.query(CaseSupportMember).one())
        db.flush()
        sync_tracked_case_event_task(db, case=case, case_event=event, actor_user_id=earner.id)
        assert task.assigned_to_user_id == earner.id
