"""Lock-release requests and read-only open."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi import HTTPException
from starlette.requests import Request
from starlette.responses import Response

from app.desktop_edit_session import (
    acquire_file_edit_session,
    edit_presence_for_files,
    release_edit_sessions_for_user,
    require_user_active_edit_session,
)
from app.file_edit_lock_service import (
    list_lock_requests_for_user,
    request_lock_release,
    respond_to_lock_request,
    withdraw_lock_release,
)
from app.models import FileEditLockRequest, FileEditSession
from app.onlyoffice_case_file_service import get_onlyoffice_editor_config, release_desktop_edit
from test_cl18_release_edit_save import _case, _file, _open_session, _session, _user


def _db():
    return _session()


def _http_request() -> Request:
    return Request({
        "type": "http",
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/",
        "raw_path": b"/",
        "query_string": b"",
        "headers": [],
        "client": ("127.0.0.1", 123),
        "server": ("test", 80),
    })


def test_request_is_answered_by_the_holder_and_can_be_withdrawn() -> None:
    db = _db()
    holder, requester, stranger = _user(db), _user(db), _user(db)
    holder.display_name = "UX Desk"
    requester.display_name = "Colin"
    db.add(holder)
    db.add(requester)
    db.commit()
    case = _case(db, holder)
    row = _file(db, case, holder)
    acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=holder)

    created = request_lock_release(db, case.id, row.id, requester)
    again = request_lock_release(db, case.id, row.id, requester)
    assert again["id"] == created["id"]
    assert created["holder_name"] == "UX Desk"
    assert created["status"] == "pending"
    inbox = list_lock_requests_for_user(db, holder)
    assert [item["id"] for item in inbox["incoming"]] == [created["id"]]
    assert list_lock_requests_for_user(db, requester)["outgoing"][0]["requester_seen"] is False

    with pytest.raises(HTTPException) as forbidden:
        respond_to_lock_request(db, uuid.UUID(created["id"]), stranger, "approve")
    assert forbidden.value.status_code == 403
    assert edit_presence_for_files(db, [row.id], requester)[row.id]["state"] == "editing"

    declined = respond_to_lock_request(db, uuid.UUID(created["id"]), holder, "decline")
    assert declined["status"] == "declined"
    assert edit_presence_for_files(db, [row.id], requester)[row.id]["display_name"] == "UX Desk"

    second = request_lock_release(db, case.id, row.id, requester)
    assert second["id"] != created["id"]
    withdrawn = withdraw_lock_release(db, case.id, row.id, uuid.UUID(second["id"]), requester)
    assert withdrawn["status"] == "withdrawn"
    assert list_lock_requests_for_user(db, holder)["incoming"] == []

    third = request_lock_release(db, case.id, row.id, requester)
    approved = respond_to_lock_request(db, uuid.UUID(third["id"]), holder, "approve")
    assert approved["status"] == "approved"
    assert row.id not in edit_presence_for_files(db, [row.id], requester)
    sessions = db.query(FileEditSession).filter(FileEditSession.file_id == row.id, FileEditSession.released_at.is_(None)).all()
    assert sessions == []


def test_unconfirmed_lock_cannot_be_requested_and_closing_approves_a_request() -> None:
    db = _db()
    holder, requester = _user(db), _user(db)
    case = _case(db, holder)
    blocked = _file(db, case, holder)
    acquire_file_edit_session(db, case_id=case.id, file_id=blocked.id, user=holder)
    holder.is_active = False
    db.add(holder)
    db.commit()
    with pytest.raises(HTTPException) as denied:
        request_lock_release(db, case.id, blocked.id, requester)
    assert denied.value.status_code == 409
    assert denied.value.detail["requestable"] is False
    assert db.query(FileEditLockRequest).count() == 0

    holder.is_active = True
    db.add(holder)
    db.commit()
    other = _file(db, case, holder)
    acquire_file_edit_session(db, case_id=case.id, file_id=other.id, user=holder)
    pending = request_lock_release(db, case.id, other.id, requester)
    release_desktop_edit(case.id, other.id, holder, db)
    saved = db.get(FileEditLockRequest, uuid.UUID(pending["id"]))
    assert saved is not None and saved.status == "approved"
    assert other.id not in edit_presence_for_files(db, [other.id], requester)


def test_read_only_open_does_not_take_the_edit_lock(tmp_path, monkeypatch) -> None:
    db = _db()
    user = _user(db)
    case = _case(db, user)
    row = _file(db, case, user)
    root = tmp_path / "files"
    root.mkdir()
    storage = Path("cases") / str(case.id) / row.original_filename
    target = root / storage
    target.parent.mkdir(parents=True)
    target.write_bytes(b"PK\x03\x04readonly")
    row.storage_path = str(storage)
    db.add(row)
    db.commit()
    monkeypatch.setenv("FILES_ROOT", str(root))
    monkeypatch.setenv("ONLYOFFICE_JWT_SECRET", "test-onlyoffice-secret")
    monkeypatch.setenv("ONLYOFFICE_DS_PUBLIC_URL", "http://onlyoffice")
    from app import file_storage
    monkeypatch.setattr(file_storage, "FILES_ROOT", root)
    from app import onlyoffice_case_file_service as service
    monkeypatch.setattr(service, "FILES_ROOT", root)

    before = db.query(FileEditSession).count()
    config = get_onlyoffice_editor_config(
        case.id, row.id, _http_request(), Response(), user, db, access="view",
    )
    assert config.editor_config["mode"] == "view"
    assert config.document["permissions"]["edit"] is False
    assert db.query(FileEditSession).count() == before
    held, _ = acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=user)
    assert held.user_id == user.id
    assert db.query(FileEditSession).filter(FileEditSession.released_at.is_(None)).count() == 1


def test_clearing_an_expired_session_approves_only_that_request() -> None:
    db = _db()
    holder, requester, other = _user(db), _user(db), _user(db)
    case = _case(db, holder)
    row = _file(db, case, holder)
    live, _ = acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=holder)
    pending = request_lock_release(db, case.id, row.id, requester)
    expired = _open_session(db, case, row, holder)
    expired.expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
    db.add(expired)
    db.commit()
    version = row.version
    ended = FileEditLockRequest(
        id=uuid.uuid4(),
        file_id=row.id,
        case_id=case.id,
        session_id=expired.id,
        requester_user_id=other.id,
        holder_user_id=holder.id,
        status="pending",
        created_at=datetime.now(timezone.utc),
    )
    db.add(ended)
    db.commit()
    taken, _ = acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=holder)
    assert taken.id == live.id
    saved = db.get(FileEditLockRequest, uuid.UUID(pending["id"]))
    db.refresh(ended)
    assert saved is not None
    assert ended.status == "approved"
    assert saved.status == "pending"
    assert row.version == version


def test_revoking_a_session_approves_its_lock_request_without_saving() -> None:
    db = _db()
    holder, requester = _user(db), _user(db)
    case = _case(db, holder)
    row = _file(db, case, holder, pending=True)
    acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=holder)
    pending = request_lock_release(db, case.id, row.id, requester)
    version = row.version

    release_edit_sessions_for_user(db, holder.id, case_id=case.id)
    db.commit()
    saved = db.get(FileEditLockRequest, uuid.UUID(pending["id"]))
    db.refresh(row)
    assert saved is not None and saved.status == "approved"
    assert row.id not in edit_presence_for_files(db, [row.id], requester)
    assert row.oo_force_save_pending is False
    assert row.version == version

    row = _file(db, case, holder)
    acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=holder)
    asked = request_lock_release(db, case.id, row.id, requester)
    holder.is_active = False
    db.add(holder)
    db.commit()
    with pytest.raises(HTTPException) as blocked:
        require_user_active_edit_session(db, row.id, holder)
    assert blocked.value.status_code == 409
    settled = db.get(FileEditLockRequest, uuid.UUID(asked["id"]))
    assert settled is not None and settled.status == "approved"
    assert row.id not in edit_presence_for_files(db, [row.id], requester)
    assert row.version == 1


def test_unanswered_request_expires_without_releasing_the_lock() -> None:
    db = _db()
    holder, requester = _user(db), _user(db)
    holder.display_name = "Colin"
    db.add(holder)
    db.commit()
    case = _case(db, holder)
    row = _file(db, case, holder)
    acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=holder)
    created = request_lock_release(db, case.id, row.id, requester)
    saved = db.get(FileEditLockRequest, uuid.UUID(created["id"]))
    assert saved is not None
    saved.created_at = datetime.now(timezone.utc) - timedelta(minutes=31)
    db.add(saved)
    db.commit()
    version = row.version

    listed = list_lock_requests_for_user(db, requester)
    assert listed["outgoing"][0]["status"] == "expired"
    assert listed["outgoing"][0]["id"] == created["id"]
    presence = edit_presence_for_files(db, [row.id], requester)[row.id]
    assert presence["state"] == "editing"
    assert presence["display_name"] == "Colin"
    db.refresh(row)
    assert row.version == version

    answered = respond_to_lock_request(db, uuid.UUID(created["id"]), holder, "approve")
    assert answered["status"] == "expired"
    assert edit_presence_for_files(db, [row.id], requester)[row.id]["state"] == "editing"
    held = list_lock_requests_for_user(db, holder)
    assert held["incoming"] == []
    assert [item["id"] for item in held["expired"]] == [created["id"]]
