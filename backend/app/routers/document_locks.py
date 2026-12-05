"""Document edit-lock release requests."""

from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import get_current_user
from app.file_edit_lock_service import (
    list_lock_requests_for_user,
    mark_lock_request_seen,
    request_lock_release,
    respond_to_lock_request,
    withdraw_lock_release,
)
from app.models import User

router = APIRouter(tags=["document-locks"])


class LockDecisionIn(BaseModel):
    decision: Literal["approve", "decline"]


@router.post("/cases/{case_id}/files/{file_id}/lock-release-request")
def create_lock_release_request(
    case_id: uuid.UUID,
    file_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return request_lock_release(db, case_id, file_id, user)


@router.post("/cases/{case_id}/files/{file_id}/lock-release-requests/{request_id}/withdraw")
def withdraw_lock_release_request(
    case_id: uuid.UUID,
    file_id: uuid.UUID,
    request_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return withdraw_lock_release(db, case_id, file_id, request_id, user)


@router.get("/users/me/document-lock-requests")
def my_document_lock_requests(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return list_lock_requests_for_user(db, user)


@router.post("/users/me/document-lock-requests/{request_id}/respond")
def answer_document_lock_request(
    request_id: uuid.UUID,
    body: LockDecisionIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return respond_to_lock_request(db, request_id, user, body.decision)


@router.post("/users/me/document-lock-requests/{request_id}/seen")
def see_document_lock_request(
    request_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return mark_lock_request_seen(db, request_id, user)
