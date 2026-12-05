"""Edit-lock enforcement and the document-list status it produces."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from app.desktop_edit_session import (
    acquire_file_edit_session,
    edit_presence_for_files,
    raise_if_files_checked_out,
)
from app.onlyoffice_case_file_service import (
    discard_onlyoffice_edit,
    publish_compose_office_file,
    release_desktop_edit,
)
from test_cl18_release_edit_save import _case, _file, _open_session, _session, _user


def _active_count(db, file_id) -> int:
    from app.models import FileEditSession

    now = datetime.now(timezone.utc)
    rows = db.query(FileEditSession).filter(FileEditSession.file_id == file_id).all()
    return sum(1 for row in rows if row.released_at is None and row.expires_at.replace(tzinfo=row.expires_at.tzinfo or timezone.utc) > now)


def test_same_user_reacquires_one_session_and_other_user_is_blocked() -> None:
    db = _session()
    owner, other = _user(db), _user(db)
    other.display_name = "Ada Lovelace"
    db.add(other)
    db.commit()
    case = _case(db, owner)
    row = _file(db, case, owner)

    first, _ = acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=owner)
    second, _ = acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=owner)
    assert second.id == first.id
    assert second.token == first.token
    assert _active_count(db, row.id) == 1
    db.refresh(row)
    assert row.oo_compose_pending is False

    with pytest.raises(HTTPException) as blocked:
        acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=other)
    assert blocked.value.status_code == 409
    assert blocked.value.detail["locked_by"] == "Editor"
    assert _active_count(db, row.id) == 1

    with pytest.raises(HTTPException) as checked_out:
        raise_if_files_checked_out(db, [row.id], action="delete")
    assert checked_out.value.status_code == 409
    assert checked_out.value.detail["locked_by"] == "Editor"

    mine = edit_presence_for_files(db, [row.id], owner)[row.id]
    theirs = edit_presence_for_files(db, [row.id], other)[row.id]
    assert mine == {
        "state": "editing",
        "user_id": str(owner.id),
        "display_name": "Editor",
        "is_current_user": True,
        "reason": None,
    }
    assert theirs["state"] == "editing"
    assert theirs["is_current_user"] is False
    assert theirs["display_name"] == "Editor"

    release_desktop_edit(case.id, row.id, other, db)
    assert _active_count(db, row.id) == 1
    release_desktop_edit(case.id, row.id, owner, db)
    assert _active_count(db, row.id) == 0
    assert row.id not in edit_presence_for_files(db, [row.id], owner)
    raise_if_files_checked_out(db, [row.id], action="delete")


def test_draft_publish_and_close_follow_the_holder_session(monkeypatch) -> None:
    db = _session()
    owner, other = _user(db), _user(db)
    case = _case(db, owner)
    row = _file(db, case, owner)
    row.oo_compose_pending = True
    row.oo_save_state = "failed"
    db.add(row)
    db.commit()
    monkeypatch.setattr("app.onlyoffice_case_file_service.log_event", lambda *a, **k: None)

    with pytest.raises(HTTPException) as missing:
        publish_compose_office_file(case.id, row.id, None, owner, db)
    assert missing.value.status_code == 409
    db.refresh(row)
    assert row.oo_compose_pending is True
    assert row.oo_save_state == "failed"

    first, _ = acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=owner)
    with pytest.raises(HTTPException) as blocked:
        publish_compose_office_file(case.id, row.id, None, other, db)
    assert blocked.value.status_code == 409
    db.refresh(row)
    assert row.oo_compose_pending is True

    release_desktop_edit(case.id, row.id, owner, db)
    db.refresh(row)
    assert row.oo_compose_pending is True
    assert row.id not in edit_presence_for_files(db, [row.id], owner)

    again, _ = acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=owner)
    assert again.file_id == first.file_id
    assert again.id != first.id
    publish_compose_office_file(case.id, row.id, None, owner, db)
    publish_compose_office_file(case.id, row.id, None, owner, db)
    db.refresh(row)
    assert row.oo_compose_pending is False
    assert edit_presence_for_files(db, [row.id], owner)[row.id]["state"] == "editing"

    draft = _file(db, case, owner)
    draft.oo_compose_pending = True
    db.add(draft)
    db.commit()
    held, _ = acquire_file_edit_session(db, case_id=case.id, file_id=draft.id, user=owner)
    with pytest.raises(HTTPException) as stranger:
        discard_onlyoffice_edit(case.id, draft.id, other, db)
    assert stranger.value.status_code == 404
    db.refresh(draft)
    assert draft.oo_compose_pending is True
    discard_onlyoffice_edit(case.id, draft.id, owner, db)
    db.refresh(draft)
    db.refresh(held)
    assert db.get(type(draft), draft.id) is not None
    assert draft.oo_compose_pending is True
    assert held.released_at is not None
    reopened, _ = acquire_file_edit_session(db, case_id=case.id, file_id=draft.id, user=owner)
    assert reopened.file_id == draft.id
    assert _active_count(db, draft.id) == 1


def test_expired_lock_can_be_taken_over_and_does_not_linger_after_close() -> None:
    db = _session()
    owner, other = _user(db), _user(db)
    other.display_name = "Grace Hopper"
    db.add(other)
    db.commit()
    case = _case(db, owner)
    row = _file(db, case, owner)
    expired = _open_session(db, case, row, owner)
    expired.expires_at = datetime.now(timezone.utc) - timedelta(minutes=5)
    db.add(expired)
    db.commit()

    raise_if_files_checked_out(db, [row.id], action="rename")
    assert row.id not in edit_presence_for_files(db, [row.id], other)

    taken, _ = acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=other)
    db.refresh(expired)
    assert expired.released_at is not None
    assert taken.user_id == other.id
    assert _active_count(db, row.id) == 1
    presence = edit_presence_for_files(db, [row.id], owner)[row.id]
    assert presence["state"] == "editing"
    assert presence["display_name"] == "Grace Hopper"
    assert presence["is_current_user"] is False

    release_desktop_edit(case.id, row.id, other, db)
    assert row.id not in edit_presence_for_files(db, [row.id], owner)
    raise_if_files_checked_out(db, [row.id], action="move")


def test_unconfirmed_but_unexpired_lock_still_blocks_and_is_not_released_by_listing() -> None:
    db = _session()
    owner, other = _user(db), _user(db)
    case = _case(db, owner)
    row = _file(db, case, owner)
    session = _open_session(db, case, row, owner)
    owner.is_active = False
    db.add(owner)
    db.commit()

    listed = edit_presence_for_files(db, [row.id], other)[row.id]
    db.refresh(session)
    assert session.released_at is None
    assert listed["state"] == "locked"
    assert "stays blocked" in listed["reason"]

    with pytest.raises(HTTPException) as blocked:
        acquire_file_edit_session(db, case_id=case.id, file_id=row.id, user=other)
    assert blocked.value.status_code == 409
    with pytest.raises(HTTPException) as checked_out:
        raise_if_files_checked_out(db, [row.id], action="delete")
    assert checked_out.value.status_code == 409
    db.refresh(session)
    assert session.released_at is None
    assert _active_count(db, row.id) == 1
