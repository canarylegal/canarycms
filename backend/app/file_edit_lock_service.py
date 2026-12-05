"""Ask the holder of a live document edit lock to release it."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.deps import require_case_access
from app.desktop_edit_session import get_active_edit_session_for_file, session_owner_still_authorized
from app.models import File as DbFile, FileEditLockRequest, User


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def approve_pending_lock_requests(
    db: Session,
    *,
    file_id: uuid.UUID,
    holder_user_id: uuid.UUID,
    now: datetime | None = None,
) -> None:
    """Mark this holder's open requests approved. Caller commits."""
    moment = now or _utcnow()
    rows = db.scalars(
        select(FileEditLockRequest).where(
            FileEditLockRequest.file_id == file_id,
            FileEditLockRequest.holder_user_id == holder_user_id,
            FileEditLockRequest.status == "pending",
        )
    ).all()
    for row in rows:
        row.status = "approved"
        row.resolved_at = moment
        db.add(row)


def _names(db: Session, request: FileEditLockRequest) -> tuple[str, str, str]:
    file = db.get(DbFile, request.file_id)
    holder = db.get(User, request.holder_user_id)
    requester = db.get(User, request.requester_user_id)
    filename = file.original_filename if file else "Document"
    holder_name = (holder.display_name if holder else None) or "Another user"
    requester_name = (requester.display_name if requester else None) or "Another user"
    return filename, holder_name, requester_name


def request_out(db: Session, request: FileEditLockRequest) -> dict:
    filename, holder_name, requester_name = _names(db, request)
    return {
        "id": str(request.id),
        "case_id": str(request.case_id),
        "file_id": str(request.file_id),
        "filename": filename,
        "holder_name": holder_name,
        "requester_name": requester_name,
        "status": request.status,
        "requester_seen": request.requester_seen_at is not None,
    }


def request_lock_release(db: Session, case_id: uuid.UUID, file_id: uuid.UUID, user: User) -> dict:
    require_case_access(case_id, user, db)
    row = db.get(DbFile, file_id)
    if not row or row.case_id != case_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")
    sess = get_active_edit_session_for_file(db, file_id)
    if sess is None or sess.user_id == user.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"message": "This document is not locked by someone else.", "requestable": False},
        )
    if session_owner_still_authorized(db, sess) is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "message": "This edit lock is still held, but the editing session can no longer be confirmed.",
                "requestable": False,
            },
        )
    existing = db.scalar(
        select(FileEditLockRequest).where(
            FileEditLockRequest.file_id == file_id,
            FileEditLockRequest.requester_user_id == user.id,
            FileEditLockRequest.session_id == sess.id,
            FileEditLockRequest.status == "pending",
        )
    )
    if existing is None:
        existing = FileEditLockRequest(
            id=uuid.uuid4(),
            file_id=file_id,
            case_id=case_id,
            session_id=sess.id,
            requester_user_id=user.id,
            holder_user_id=sess.user_id,
            status="pending",
            created_at=_utcnow(),
        )
        db.add(existing)
        db.commit()
        db.refresh(existing)
    return request_out(db, existing)


def withdraw_lock_release(db: Session, case_id: uuid.UUID, file_id: uuid.UUID, request_id: uuid.UUID, user: User) -> dict:
    require_case_access(case_id, user, db)
    row = db.get(FileEditLockRequest, request_id)
    if row is None or row.case_id != case_id or row.file_id != file_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Request not found")
    if row.requester_user_id != user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You did not make this request")
    if row.status == "pending":
        row.status = "withdrawn"
        row.resolved_at = _utcnow()
        db.add(row)
        db.commit()
        db.refresh(row)
    return request_out(db, row)


def list_lock_requests_for_user(db: Session, user: User) -> dict:
    incoming = db.scalars(
        select(FileEditLockRequest)
        .where(FileEditLockRequest.holder_user_id == user.id, FileEditLockRequest.status == "pending")
        .order_by(FileEditLockRequest.created_at.asc())
    ).all()
    outgoing = db.scalars(
        select(FileEditLockRequest)
        .where(
            FileEditLockRequest.requester_user_id == user.id,
            FileEditLockRequest.status.in_(("pending", "approved", "declined")),
            FileEditLockRequest.requester_seen_at.is_(None),
        )
        .order_by(FileEditLockRequest.created_at.asc())
    ).all()
    return {
        "incoming": [request_out(db, row) for row in incoming],
        "outgoing": [request_out(db, row) for row in outgoing],
    }


def respond_to_lock_request(db: Session, request_id: uuid.UUID, user: User, decision: str) -> dict:
    row = db.get(FileEditLockRequest, request_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Request not found")
    require_case_access(row.case_id, user, db)
    if row.holder_user_id != user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the lock holder can answer this request")
    if row.status != "pending":
        return request_out(db, row)
    if decision == "decline":
        row.status = "declined"
        row.resolved_at = _utcnow()
        db.add(row)
        db.commit()
        db.refresh(row)
        return request_out(db, row)
    if decision != "approve":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Choose approve or decline")
    from app.onlyoffice_case_file_service import release_desktop_edit

    release_desktop_edit(row.case_id, row.file_id, user, db)
    db.refresh(row)
    if row.status == "pending":
        row.status = "approved"
        row.resolved_at = _utcnow()
        db.add(row)
        db.commit()
        db.refresh(row)
    return request_out(db, row)


def mark_lock_request_seen(db: Session, request_id: uuid.UUID, user: User) -> dict:
    row = db.get(FileEditLockRequest, request_id)
    if row is None or row.requester_user_id != user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Request not found")
    if row.requester_seen_at is None and row.status != "pending":
        row.requester_seen_at = _utcnow()
        db.add(row)
        db.commit()
        db.refresh(row)
    return request_out(db, row)
