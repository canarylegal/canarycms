from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import JSON, create_engine, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import sessionmaker

from app.db import get_db
from app.deps import get_current_user
from app.matter_support import replace_case_support, replace_user_team, team_member_ids
from app.models import Base, Case, CaseSupportMember, User, UserPermissionCategory, UserRole, UserTeamMember
from app.routers import users


def test_team_permission_is_fee_earner_files_and_saved_members_stay(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'team.db'}")
    tables = [model.__table__ for model in (User, UserPermissionCategory, UserTeamMember, Case, CaseSupportMember)]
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
        desk_category = UserPermissionCategory(name="Desk", perm_fee_earner=False)
        db.add_all([fee_category, desk_category])
        db.flush()
        earner = User(
            email="earner@example.com", password_hash="fixture", display_name="Earner", initials="FE",
            role=UserRole.user, is_active=True, permission_category_id=fee_category.id,
        )
        colleague = User(
            email="colleague@example.com", password_hash="fixture", display_name="Colleague", initials="CO",
            role=UserRole.user, is_active=True, permission_category_id=desk_category.id,
        )
        inactive = User(
            email="inactive@example.com", password_hash="fixture", display_name="Inactive", initials="IN",
            role=UserRole.user, is_active=False, permission_category_id=desk_category.id,
        )
        extras = [
            User(
                email=f"extra{i}@example.com", password_hash="fixture", display_name=f"Extra {i}", initials=f"E{i}",
                role=UserRole.user, is_active=True, permission_category_id=desk_category.id,
            )
            for i in range(5)
        ]
        db.add_all([earner, colleague, inactive, *extras])
        db.flush()
        earner_id, colleague_id, inactive_id, desk_id = earner.id, colleague.id, inactive.id, desk_category.id
        extra_ids = [user.id for user in extras]
        case = Case(
            case_number="000099", title="Support matter", fee_earner_user_id=earner_id, created_by=earner_id,
        )
        db.add(case)
        db.flush()
        case_id = case.id

    app = FastAPI()
    app.include_router(users.router)
    acting = {"id": colleague_id}

    def session_dependency():
        with sessions() as db:
            yield db

    def current_user():
        with sessions() as db:
            return db.get(User, acting["id"])

    app.dependency_overrides[get_db] = session_dependency
    app.dependency_overrides[get_current_user] = current_user

    with TestClient(app) as client:
        denied = client.put("/users/me/team", json={"user_ids": [str(earner_id)]})
        assert denied.status_code == 403
        visible = client.get(f"/users/{earner_id}/team")
        assert visible.status_code == 200
        assert visible.json()["user_ids"] == []

        acting["id"] = earner_id
        saved = client.put("/users/me/team", json={"user_ids": [str(colleague_id), str(colleague_id), str(earner_id)]})
        assert saved.status_code == 200, saved.text
        assert saved.json()["user_ids"] == [str(colleague_id)]
        rejected = client.put("/users/me/team", json={"user_ids": [str(inactive_id)]})
        assert rejected.status_code == 400
        assert client.get("/users/me/team").json()["user_ids"] == [str(colleague_id)]
        too_many = client.put(
            "/users/me/team",
            json={"user_ids": [str(colleague_id), *[str(user_id) for user_id in extra_ids]]},
        )
        assert too_many.status_code == 400
        assert "5" in too_many.json()["detail"]
        assert client.get("/users/me/team").json()["user_ids"] == [str(colleague_id)]

        acting["id"] = colleague_id
        shared = client.get(f"/users/{earner_id}/team")
        assert shared.status_code == 200
        assert shared.json()["user_ids"] == [str(colleague_id)]

    with sessions.begin() as db:
        owner = db.get(User, earner_id)
        owner.permission_category_id = desk_id
        try:
            replace_user_team(db, owner, [colleague_id])
        except HTTPException as error:
            assert error.status_code == 403
        else:
            raise AssertionError("team replace should be refused")
        assert team_member_ids(db, earner_id) == [colleague_id]

        matter = db.get(Case, case_id)
        db.add(CaseSupportMember(case_id=matter.id, user_id=colleague_id))
        db.flush()
        try:
            replace_case_support(db, matter, [inactive_id], strict=True)
        except HTTPException as error:
            assert error.status_code == 400
        else:
            raise AssertionError("inactive support should be refused")
        stored = db.scalars(select(CaseSupportMember.user_id).where(CaseSupportMember.case_id == case_id)).all()
        assert stored == [colleague_id]
        try:
            replace_case_support(db, matter, [colleague_id, *extra_ids], strict=True)
        except HTTPException as error:
            assert error.status_code == 400
            assert "5" in error.detail
        else:
            raise AssertionError("a sixth support member should be refused")
        stored = db.scalars(select(CaseSupportMember.user_id).where(CaseSupportMember.case_id == case_id)).all()
        assert stored == [colleague_id]


def test_support_merge_codes_follow_the_matter_list():
    from types import SimpleNamespace

    from app.docx_util.merge_fields import build_merge_fields

    ada = SimpleNamespace(display_name="Ada", job_title="Solicitor", initials="AL", email="ada@example.com")
    grace = SimpleNamespace(display_name="Grace", job_title="Clerk", initials="GH", email="grace@example.com")
    fields = build_merge_fields(
        SimpleNamespace(title="Matter", case_number="000001"),
        support_members=[ada, grace],
    )
    assert fields["[SUPPORT_1]"] == "Ada"
    assert fields["[SUPPORT_1_JOB_TITLE]"] == "Solicitor"
    assert fields["[SUPPORT_1_INITIALS]"] == "AL"
    assert fields["[SUPPORT_2]"] == "Grace"
    assert fields["[SUPPORT_2_INITIALS]"] == "GH"
    assert fields["[SUPPORT_3]"] == ""
    assert fields["[SUPPORT_5_JOB_TITLE]"] == ""


def test_my_matters_include_fee_earner_and_support(tmp_path):
    from app.matter_support import user_on_matter_clause

    engine = create_engine(f"sqlite:///{tmp_path / 'scope.db'}")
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
        earner = User(
            email="scope-earner@example.com", password_hash="fixture", display_name="Earner", initials="SE",
            role=UserRole.user, is_active=True,
        )
        other = User(
            email="scope-other@example.com", password_hash="fixture", display_name="Other", initials="SO",
            role=UserRole.user, is_active=True,
        )
        db.add_all([earner, other])
        db.flush()
        owned = Case(case_number="000101", title="Owned", fee_earner_user_id=earner.id, created_by=earner.id)
        helped = Case(case_number="000102", title="Helped", fee_earner_user_id=other.id, created_by=other.id)
        elsewhere = Case(case_number="000103", title="Elsewhere", fee_earner_user_id=other.id, created_by=other.id)
        db.add_all([owned, helped, elsewhere])
        db.flush()
        db.add(CaseSupportMember(case_id=helped.id, user_id=earner.id, position=1))
        db.flush()
        found = set(db.scalars(select(Case.id).where(user_on_matter_clause(earner.id))).all())
        assert found == {owned.id, helped.id}


def test_whitelist_includes_new_support_and_blacklist_does_not(tmp_path):
    from app.matter_support import include_support_on_whitelist
    from app.models import AuditEvent, CaseAccessMode, CaseAccessRule, CaseLockMode

    engine = create_engine(f"sqlite:///{tmp_path / 'whitelist.db'}")
    tables = [model.__table__ for model in (User, Case, CaseSupportMember, CaseAccessRule, AuditEvent)]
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
            email="wl-earner@example.com", password_hash="fixture", display_name="Earner", initials="WE",
            role=UserRole.user, is_active=True,
        )
        support = User(
            email="wl-support@example.com", password_hash="fixture", display_name="Support", initials="WS",
            role=UserRole.user, is_active=True,
        )
        kept_off = User(
            email="wl-kept@example.com", password_hash="fixture", display_name="Kept off", initials="WK",
            role=UserRole.user, is_active=True,
        )
        db.add_all([earner, support, kept_off])
        db.flush()
        whitelisted = Case(
            case_number="000201", title="Whitelist", fee_earner_user_id=earner.id, created_by=earner.id,
            lock_mode=CaseLockMode.allow_list,
        )
        blacklisted = Case(
            case_number="000202", title="Blacklist", fee_earner_user_id=earner.id, created_by=earner.id,
            lock_mode=CaseLockMode.open_by_default,
        )
        db.add_all([whitelisted, blacklisted])
        db.flush()
        db.add_all([
            CaseSupportMember(case_id=whitelisted.id, user_id=support.id, position=1),
            CaseSupportMember(case_id=whitelisted.id, user_id=kept_off.id, position=2),
            CaseSupportMember(case_id=blacklisted.id, user_id=support.id, position=1),
        ])
        db.flush()
        include_support_on_whitelist(db, whitelisted, [support.id], actor_user_id=earner.id)
        include_support_on_whitelist(db, whitelisted, [support.id], actor_user_id=earner.id)
        include_support_on_whitelist(db, blacklisted, [support.id], actor_user_id=earner.id)
        rules = db.scalars(select(CaseAccessRule)).all()
        assert [(rule.case_id, rule.user_id, rule.mode) for rule in rules] == [
            (whitelisted.id, support.id, CaseAccessMode.allow),
        ]
