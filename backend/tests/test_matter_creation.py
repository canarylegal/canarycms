import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import JSON, create_engine, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import sessionmaker

from app import firm_module_runtime
from app.db import get_db
from app.deps import get_current_user
from app.models import (
    AuditEvent, Base, Case, CaseContact, CasePropertyDetails, CaseReferenceCounter, CaseSource,
    CaseSupportMember, Contact, ContactType, FirmSettings, MatterHeadType, MatterSubType, MatterSubTypeMenu,
    PortalMatterBlock, User, UserRole, UserTeamMember,
)
from app.routers import cases


@pytest.fixture
def matter_app(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'matter.db'}")
    tables = [model.__table__ for model in (
        AuditEvent, Case, CaseContact, CasePropertyDetails, CaseReferenceCounter, CaseSource, CaseSupportMember,
        Contact, FirmSettings, MatterHeadType, MatterSubType, MatterSubTypeMenu, PortalMatterBlock, User, UserTeamMember,
    )]
    original_types = [(column, column.type) for table in tables for column in table.columns if isinstance(column.type, JSONB)]
    try:
        for column, _ in original_types:
            column.type = JSON()
        Base.metadata.create_all(engine, tables=tables)
    finally:
        for column, original in original_types:
            column.type = original

    sessions = sessionmaker(bind=engine, autoflush=False)
    with sessions.begin() as db:
        user = User(email="creation@example.com", password_hash="fixture", display_name="Creator", initials="CR",
                    role=UserRole.admin, is_active=True)
        support = User(email="support@example.com", password_hash="fixture", display_name="Support Colleague",
                       initials="SC", role=UserRole.user, is_active=True)
        other = User(email="other-earner@example.com", password_hash="fixture", display_name="Other Earner",
                     initials="OE", role=UserRole.admin, is_active=True)
        head = MatterHeadType(name="Conveyancing")
        contact = Contact(type=ContactType.person, name="Existing Client", email="existing@example.com")
        db.add_all([user, support, other, head, contact])
        db.flush()
        sub = MatterSubType(head_type_id=head.id, name="Purchase", prefix="Purchase of")
        db.add(sub)
        db.flush()
        db.add(MatterSubTypeMenu(sub_type_id=sub.id, name="Property"))
        user_id, contact_id, sub_id = user.id, contact.id, sub.id
        support_id, other_id = support.id, other.id

    events = []
    monkeypatch.setattr(firm_module_runtime, "process_matter_created", lambda db, **event: events.append(event))
    app = FastAPI()
    app.include_router(cases.router)

    def session_dependency():
        with sessions() as db:
            yield db

    def current_user():
        with sessions() as db:
            return db.get(User, user_id)

    app.dependency_overrides[get_db] = session_dependency
    app.dependency_overrides[get_current_user] = current_user
    sessions.support_user_id = support_id
    sessions.other_fee_earner_id = other_id
    payload = {
        "creation_key": str(uuid.uuid4()),
        "matter_description": "Purchase of 7 Test Street",
        "matter_sub_type_id": str(sub_id),
        "fee_earner_user_id": str(user_id),
        "status": "quote",
        "portal_enabled": True,
        "source_name": "A test referral",
        "clients": [
            {"contact_id": str(contact_id)},
            {"new_contact": {"type": "person", "name": "New Client", "email": "new@example.com"}},
        ],
        "property_details": {
            "uk": {"line1": "7 Test Street"},
            "title_numbers": [" TITLE7 ", ""],
            "tenure": "freehold",
        },
    }

    try:
        with TestClient(app, raise_server_exceptions=False) as client:
            yield client, sessions, payload, events
    finally:
        engine.dispose()


def _count(db, model):
    return db.scalar(select(func.count()).select_from(model))


def test_lost_reply_and_retries_recover_same_complete_quote(matter_app):
    client, sessions, payload, events = matter_app
    # Pretend the first 201 never reached the wizard. Both subsequent retries use the original payload.
    assert client.post("/cases", json=payload).status_code == 201
    with sessions() as db:
        original_id = db.scalar(select(Case.id))
        assert original_id is not None
    with ThreadPoolExecutor(max_workers=2) as workers:
        responses = list(workers.map(lambda _: client.post("/cases", json=payload), range(2)))
    for response in responses:
        assert response.status_code == 201, response.text
        assert response.json()["id"] == str(original_id)
        assert response.json()["case_number"] == "Q000001"
        assert response.json()["client_name"] == "Existing Client, New Client"
        assert response.json()["portal_enabled"] is True
    assert client.post("/cases", json={**payload, "matter_description": "Different matter"}).status_code == 409
    with sessions() as db:
        assert _count(db, Case) == 1
        assert _count(db, Contact) == 2
        assert _count(db, CaseContact) == 2
        assert _count(db, CaseSource) == 1
        assert _count(db, AuditEvent) == 3
        assert db.get(CasePropertyDetails, original_id).payload["title_numbers"] == ["TITLE7"]
        assert db.get(CaseReferenceCounter, 1).next_value == 2
    assert len(events) == 1


def test_concurrent_first_submissions_only_create_one_matter(matter_app):
    client, sessions, payload, events = matter_app
    with ThreadPoolExecutor(max_workers=2) as workers:
        first, retry = workers.map(lambda _: client.post("/cases", json=payload), range(2))
    assert first.status_code == retry.status_code == 201
    assert first.json() == retry.json()
    with sessions() as db:
        assert _count(db, Case) == 1
        assert _count(db, CaseContact) == 2
        assert db.get(CaseReferenceCounter, 1).next_value == 2
    assert len(events) == 1


def test_property_failure_rolls_back_matter_client_directory_links_source_and_reference(matter_app, monkeypatch):
    client, sessions, payload, events = matter_app
    stage_property = cases.stage_property_details

    def interrupted(db, case_id, draft):
        stage_property(db, case_id, draft)
        db.flush()
        raise RuntimeError("interrupted while saving property")

    with monkeypatch.context() as patch:
        patch.setattr(cases, "stage_property_details", interrupted)
        assert client.post("/cases", json=payload).status_code == 500
    with sessions() as db:
        assert _count(db, Case) == _count(db, CaseContact) == _count(db, CasePropertyDetails) == 0
        assert _count(db, CaseSource) == _count(db, AuditEvent) == _count(db, CaseReferenceCounter) == 0
        assert _count(db, Contact) == 1
    assert events == []
    retry = client.post("/cases", json=payload)
    assert retry.status_code == 201, retry.text
    assert retry.json()["case_number"] == "Q000001"


def test_missing_existing_client_and_invalid_new_email_create_nothing(matter_app):
    client, sessions, payload, _ = matter_app
    missing = {**payload, "clients": [payload["clients"][1], {"contact_id": str(uuid.uuid4())}]}
    assert client.post("/cases", json=missing).json()["detail"]["code"] == "matter_client_missing"
    invalid = {**payload, "clients": [{"new_contact": {"type": "person", "name": "New Client", "email": "invalid"}}]}
    response = client.post("/cases", json=invalid)
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body", "clients", 0, "new_contact", "email"]
    with sessions() as db:
        assert _count(db, Case) == _count(db, CaseContact) == _count(db, CasePropertyDetails) == 0
        assert _count(db, Contact) == 1


def test_support_defaults_to_the_fee_earner_team_unless_the_client_sends_a_list(matter_app):
    client, sessions, payload, _ = matter_app
    support_id = sessions.support_user_id
    with sessions.begin() as db:
        db.add(UserTeamMember(owner_user_id=uuid.UUID(payload["fee_earner_user_id"]), member_user_id=support_id))
    omitted = {**payload, "creation_key": str(uuid.uuid4()), "matter_description": "Team default matter"}
    created = client.post("/cases", json=omitted)
    assert created.status_code == 201, created.text
    assert created.json()["support_user_ids"] == [str(support_id)]

    explicit = {
        **payload,
        "creation_key": str(uuid.uuid4()),
        "matter_description": "Chosen support matter",
        "support_user_ids": [],
    }
    empty = client.post("/cases", json=explicit)
    assert empty.status_code == 201, empty.text
    assert empty.json()["support_user_ids"] == []

    chosen = {
        **payload,
        "creation_key": str(uuid.uuid4()),
        "matter_description": "Fee earner is not support",
        "support_user_ids": [payload["fee_earner_user_id"], str(support_id), str(support_id)],
    }
    kept = client.post("/cases", json=chosen)
    assert kept.status_code == 201, kept.text
    assert kept.json()["support_user_ids"] == [str(support_id)]

    case_id = kept.json()["id"]
    moved = client.patch(f"/cases/{case_id}", json={"fee_earner_user_id": str(sessions.other_fee_earner_id)})
    assert moved.status_code == 200, moved.text
    assert moved.json()["fee_earner_user_id"] == str(sessions.other_fee_earner_id)
    assert moved.json()["support_user_ids"] == [str(support_id)]

    replaced = client.patch(f"/cases/{case_id}", json={"support_user_ids": [str(sessions.other_fee_earner_id)]})
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["support_user_ids"] == []
    assert replaced.json()["fee_earner_user_id"] == str(sessions.other_fee_earner_id)


def test_legacy_post_still_creates_without_clients_or_property(matter_app):
    client, sessions, payload, _ = matter_app
    legacy = {key: payload[key] for key in ("matter_description", "matter_sub_type_id", "fee_earner_user_id")}
    first = client.post("/cases", json=legacy)
    second = client.post("/cases", json=legacy)
    assert first.status_code == second.status_code == 201
    assert first.json()["case_number"] == "000001"
    assert second.json()["case_number"] == "000002"
    with sessions() as db:
        assert _count(db, Case) == 2
        assert _count(db, CaseContact) == _count(db, CasePropertyDetails) == 0
