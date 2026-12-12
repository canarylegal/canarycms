"""Edit-session lease for in-browser ONLYOFFICE (download URL plus callback save)."""

from __future__ import annotations

import hashlib
import os
import secrets
import uuid
import zlib
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, status
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.models import File as DbFile, FileCategory, FileEditSession, User


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def webdav_session_hours() -> int:
    try:
        return max(1, min(72, int(os.getenv("WEBDAV_SESSION_HOURS", "8"))))
    except ValueError:
        return 8


def _locked_by_name(db: Session, sess: FileEditSession) -> str:
    other = db.get(User, sess.user_id)
    return (other.display_name if other else None) or "Another user"


def active_edit_sessions_for_files(db: Session, file_ids: list[uuid.UUID]) -> list[FileEditSession]:
    if not file_ids:
        return []
    now = _utcnow()
    return list(
        db.execute(
            select(FileEditSession).where(
                FileEditSession.file_id.in_(file_ids),
                FileEditSession.released_at.is_(None),
                FileEditSession.expires_at > now,
            )
        )
        .scalars()
        .all()
    )


def raise_if_files_checked_out(db: Session, file_ids: list[uuid.UUID], *, action: str = "change") -> None:
    """Reject rename/move/delete when any of the files has an active editor session (CL-06)."""
    active = active_edit_sessions_for_files(db, file_ids)
    if not active:
        return
    locked_name = _locked_by_name(db, active[0])
    raise HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "message": (
                f"This file is open for editing by {locked_name}. "
                f"Close the editor before you {action} it."
            ),
            "locked_by": locked_name,
        },
    )


def _approve_requests_for_released_sessions(db: Session, sessions: list[FileEditSession], now: datetime) -> None:
    """Settle lock requests for sessions that just ended. Does not commit."""
    if not sessions:
        return
    from app.file_edit_lock_service import approve_pending_lock_requests

    approve_pending_lock_requests(db, session_ids=[sess.id for sess in sessions], now=now)


def release_edit_sessions_for_user(
    db: Session,
    user_id: uuid.UUID,
    *,
    case_id: uuid.UUID | None = None,
) -> int:
    """Mark open edit sessions released (account disable / matter deny). Returns count released."""
    now = _utcnow()
    q = select(FileEditSession).where(
        FileEditSession.user_id == user_id,
        FileEditSession.released_at.is_(None),
        FileEditSession.expires_at > now,
    )
    if case_id is not None:
        q = q.where(FileEditSession.case_id == case_id)
    rows = list(db.execute(q).scalars().all())
    file_ids = {sess.file_id for sess in rows}
    for sess in rows:
        sess.released_at = now
        db.add(sess)
    _approve_requests_for_released_sessions(db, rows, now)
    # CL-18 / CL-07: do not leave force-save pending after revoke (callback must not persist).
    for fid in sorted(file_ids):
        frow = db.execute(select(DbFile).where(DbFile.id == fid).with_for_update()
                          .execution_options(populate_existing=True)).scalar_one_or_none()
        if frow is not None and frow.oo_force_save_pending:
            frow.oo_save_state = "failed"
            frow.oo_force_save_pending = False
            frow.updated_at = now
            db.add(frow)
    return len(rows)


def session_owner_still_authorized(db: Session, sess: FileEditSession) -> User | None:
    """Return the session owner if they may still edit; otherwise None (CL-07)."""
    from app.deps import get_case_if_accessible

    user = db.get(User, sess.user_id)
    if user is None or not user.is_active:
        return None
    if sess.case_id is not None and get_case_if_accessible(sess.case_id, user, db) is None:
        return None
    return user


_EDIT_SESSION_REQUIRED_DETAIL = (
    "This document is no longer checked out for editing. Reload the editor to save changes."
)


def get_active_edit_session_for_file(db: Session, file_id: uuid.UUID) -> FileEditSession | None:
    """Return any non-expired, unreleased edit session for ``file_id`` (ONLYOFFICE callback path)."""
    now = _utcnow()
    return (
        db.execute(
            select(FileEditSession)
            .where(
                FileEditSession.file_id == file_id,
                FileEditSession.released_at.is_(None),
                FileEditSession.expires_at > now,
            )
            .order_by(FileEditSession.created_at.desc())
            .limit(1)
        )
        .scalars()
        .first()
    )


def _onlyoffice_instance_prefix() -> str:
    """Stable deployment identity, supplied outside a database that may be cloned."""
    value = (os.getenv("ONLYOFFICE_INSTANCE_ID") or "").strip()
    if not value:
        return ""  # Existing dedicated deployments retain their active sessions.
    return uuid.UUID(value).hex + "."


def ensure_session_document_key(db: Session, sess: FileEditSession, *, candidate: str) -> str:
    """Return a stable ONLYOFFICE key, namespaced when a deployment ID is configured.

    When the same user re-acquires (Strict Mode / duplicate config), reuse the existing key so
    the Document Server JWT and callback stay aligned with the document-session token.
    """
    existing = (getattr(sess, "document_key", None) or "").strip()
    prefix = _onlyoffice_instance_prefix()
    if existing and (not prefix or existing.startswith(prefix)):
        return existing
    key = (candidate or "").strip()
    if not key:
        raise ValueError("document_key candidate must be non-empty")
    if prefix:
        key = prefix + hashlib.sha256(key.encode()).hexdigest()
    if len(key) > 128:
        key = key[:128]
    sess.document_key = key
    db.add(sess)
    db.commit()
    db.refresh(sess)
    return key


def session_matches_document_key(sess: FileEditSession, document_key: str | None) -> bool:
    expected = (getattr(sess, "document_key", None) or "").strip()
    got = (document_key or "").strip()
    prefix = _onlyoffice_instance_prefix()
    if prefix and not got.startswith(prefix):
        return False
    if not expected or not got:
        return False
    return expected == got


def require_user_active_edit_session(db: Session, file_id: uuid.UUID, user: User) -> FileEditSession:
    """Require an active edit session owned by ``user`` before staff-initiated save paths (CL-18)."""
    now = _utcnow()
    sess = (
        db.execute(
            select(FileEditSession)
            .where(
                FileEditSession.file_id == file_id,
                FileEditSession.user_id == user.id,
                FileEditSession.released_at.is_(None),
                FileEditSession.expires_at > now,
            )
            .order_by(FileEditSession.created_at.desc())
            .limit(1)
        )
        .scalars()
        .first()
    )
    if sess is None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_EDIT_SESSION_REQUIRED_DETAIL)
    if session_owner_still_authorized(db, sess) is None:
        sess.released_at = now
        db.add(sess)
        _approve_requests_for_released_sessions(db, [sess], now)
        db.commit()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_EDIT_SESSION_REQUIRED_DETAIL)
    return sess


def acquire_file_edit_session(
    db: Session,
    *,
    case_id: uuid.UUID | None,
    file_id: uuid.UUID,
    user: User,
) -> tuple[FileEditSession, DbFile]:
    """
    Return an edit session for this user and file.

    If the same user already has exactly one active session for this file, it is returned as-is (avoids
    invalidating a ONLYOFFICE JWT when the client double-calls acquire). Otherwise any prior sessions for
    this user on the file are released and a new session is created.

    Raises 409 if another user holds an active session.
    """
    row = db.get(DbFile, file_id)
    if not row or row.case_id != case_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")
    from app.upload_scanning import require_available
    require_available(row)
    if row.category == FileCategory.system:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot edit folder markers.",
        )

    # Serialize checkout per file so two concurrent onlyoffice-config calls (e.g. React Strict Mode)
    # cannot both insert an active FileEditSession. That leaves two rows for the same user+file; the
    # next acquire hits len(mine) > 1, releases *all* (including the token already embedded in a JWT
    # ONLYOFFICE is fetching) → document download 404 → ONLYOFFICE error -4 "Download failed."
    bind = db.get_bind()
    if bind.dialect.name == "postgresql":
        lock_k2 = zlib.crc32(file_id.bytes) & 0x7FFFFFFF
        db.execute(text("SELECT pg_advisory_xact_lock(582013711, :k2)"), {"k2": lock_k2})

    now = _utcnow()
    active = (
        db.execute(
            select(FileEditSession).where(
                FileEditSession.file_id == file_id,
                FileEditSession.released_at.is_(None),
                FileEditSession.expires_at > now,
            )
        )
        .scalars()
        .all()
    )
    others = [s for s in active if s.user_id != user.id]
    if others:
        locked_name = _locked_by_name(db, others[0])
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "message": f"This file is already being edited by {locked_name}.",
                "locked_by": locked_name,
                "requestable": session_owner_still_authorized(db, others[0]) is not None,
            },
        )

    # Expired sessions do not block checkout. Clear them when a new edit starts
    # so a later close is not left with an unreleased row.
    stale = list(
        db.execute(
            select(FileEditSession).where(
                FileEditSession.file_id == file_id,
                FileEditSession.released_at.is_(None),
                FileEditSession.expires_at <= now,
            )
        )
        .scalars()
        .all()
    )
    for old in stale:
        old.released_at = now
        db.add(old)

    mine = [s for s in active if s.user_id == user.id]
    # Re-use the existing document session when the same user hits acquire again immediately (e.g. React
    # StrictMode / duplicate onlyoffice-config). Releasing the prior session here invalidates document.url
    # in a JWT that ONLYOFFICE has not fetched yet → blank editor and no document download in backend logs.
    if len(mine) == 1:
        sess = mine[0]
        if stale:
            _approve_requests_for_released_sessions(db, stale, now)
            db.commit()
        db.refresh(sess)
        return sess, row

    for s in mine:
        s.released_at = now
        db.add(s)
    _approve_requests_for_released_sessions(db, [*stale, *mine], now)

    hours = webdav_session_hours()
    expires = now + timedelta(hours=hours)
    token = secrets.token_urlsafe(48)
    sess = FileEditSession(
        id=uuid.uuid4(),
        token=token,
        file_id=file_id,
        case_id=case_id,
        user_id=user.id,
        created_at=now,
        expires_at=expires,
        released_at=None,
    )
    db.add(sess)
    db.commit()
    db.refresh(sess)
    return sess, row


def edit_presence_for_files(db: Session, file_ids: list[uuid.UUID], viewer: User) -> dict[uuid.UUID, dict]:
    """Staff document-list signal for the sessions that still block editing.

    Uses the same unreleased, unexpired sessions as checkout and acquire.
    A confirmed owner is Editing. A session that still blocks, but whose owner
    can no longer be confirmed, is Locked. An expired or released session is
    neither: it does not block a new editor.
    """
    if not file_ids:
        return {}
    sessions = active_edit_sessions_for_files(db, file_ids)
    grouped: dict[uuid.UUID, list[FileEditSession]] = {}
    for sess in sessions:
        grouped.setdefault(sess.file_id, []).append(sess)
    out: dict[uuid.UUID, dict] = {}
    for file_id, rows in grouped.items():
        rows.sort(key=lambda sess: sess.created_at or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
        confirmed: FileEditSession | None = None
        blocking: FileEditSession | None = None
        for sess in rows:
            if session_owner_still_authorized(db, sess) is not None:
                confirmed = sess
                break
            blocking = blocking or sess
        if confirmed is not None:
            out[file_id] = {
                "state": "editing",
                "user_id": str(confirmed.user_id),
                "display_name": _locked_by_name(db, confirmed),
                "is_current_user": confirmed.user_id == viewer.id,
                "reason": None,
            }
        elif blocking is not None:
            out[file_id] = {
                "state": "locked",
                "user_id": str(blocking.user_id),
                "display_name": _locked_by_name(db, blocking),
                "is_current_user": False,
                "reason": "An edit lock is still held, but the editing session can no longer be confirmed. Editing stays blocked until that lock is released.",
            }
    return out
