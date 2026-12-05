"""Lock-release requests and read-only open."""

from __future__ import annotations

import uuid
from pathlib import Path

import pytest
from fastapi import HTTPException
from starlette.requests import Request
from starlette.responses import Response

from app.desktop_edit_session import acquire_file_edit_session, edit_presence_for_files
from app.file_edit_lock_service import (
    list_lock_requests_for_user,
    request_lock_release,
    respond_to_lock_request,
    withdraw_lock_release,
)
from app.models import FileEditLockRequest, FileEditSession
from app.onlyoffice_case_file_service import get_onlyoffice_editor_config, release_desktop_edit
from test_cl18_release_edit_save import _case, _file, _session, _user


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
