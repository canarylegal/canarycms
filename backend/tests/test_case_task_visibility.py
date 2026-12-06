"""The Tasks menu lists tasks assigned to the signed-in user."""

from sqlalchemy import JSON, create_engine, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import sessionmaker

from app.case_task_visibility import case_task_ribbon_visibility_clause
from app.models import Base, Case, CaseTask, User, UserRole


def test_tasks_menu_hides_private_tasks_assigned_to_someone_else(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'tasks.db'}")
    tables = [model.__table__ for model in (User, Case, CaseTask)]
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
        author = User(
            email="author@example.com", password_hash="fixture", display_name="Author", initials="AU",
            role=UserRole.user, is_active=True,
        )
        colleague = User(
            email="colleague@example.com", password_hash="fixture", display_name="Colleague", initials="CO",
            role=UserRole.user, is_active=True,
        )
        db.add_all([author, colleague])
        db.flush()
        case = Case(
            case_number="000200", title="Task visibility", fee_earner_user_id=author.id, created_by=author.id,
        )
        db.add(case)
        db.flush()
        mine = CaseTask(
            case_id=case.id, created_by_user_id=colleague.id, title="Assigned to me",
            assigned_to_user_id=author.id, is_private=True,
        )
        theirs = CaseTask(
            case_id=case.id, created_by_user_id=author.id, title="Private but theirs",
            assigned_to_user_id=colleague.id, is_private=True,
        )
        unassigned = CaseTask(
            case_id=case.id, created_by_user_id=author.id, title="Private and unassigned",
            assigned_to_user_id=None, is_private=True,
        )
        db.add_all([mine, theirs, unassigned])
        db.flush()

        shown = set(db.scalars(select(CaseTask.id).where(case_task_ribbon_visibility_clause(author.id))).all())
        assert shown == {mine.id}
