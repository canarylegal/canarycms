"""Staff support tickets and bug reports - e-mailed to the configured support inbox."""

from __future__ import annotations

import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.audit import log_event
from app.brand_config import product_name
from app.firm_support import SupportView, configuration
from app.db import get_db
from app.deps import get_current_user
from app.firm_email_service import FirmEmailMessage, send_firm_email
from app.models import User

log = logging.getLogger(__name__)

router = APIRouter(prefix="/support", tags=["support"])

SupportKind = Literal["support", "bug"]


URGENCY_LABELS: dict[int, str] = {
    1: "Slight problem",
    2: "Low",
    3: "Normal",
    4: "High",
    5: "Urgent",
}


class SupportTicketIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action_id: str = Field(min_length=1, max_length=40)
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    subject: str = Field(min_length=1, max_length=200)
    message: str = Field(min_length=1, max_length=8000)
    urgency: int = Field(ge=1, le=5)
    phone: str | None = Field(default=None, max_length=40)


class SupportTicketOut(BaseModel):
    ok: bool = True


def _kind_label(kind: SupportKind) -> str:
    return "Bug report" if kind == "bug" else "Support ticket"


@router.get("/config", response_model=SupportView)
def support_configuration(
    response: Response, _user: User = Depends(get_current_user), db: Session = Depends(get_db),
) -> SupportView:
    response.headers["Cache-Control"] = "private, no-store"
    return configuration(db)[0]


@router.post("/ticket", response_model=SupportTicketOut)
def submit_support_ticket(
    payload: SupportTicketIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SupportTicketOut:
    subject = (payload.subject or "").strip()
    message = (payload.message or "").strip()
    phone = (payload.phone or "").strip()
    if not subject or not message:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Subject and message are required.")

    config, package_id = configuration(db)
    if config.state != 'available':
        raise HTTPException(status_code=409, detail='Support is unavailable. Contact your provider directly.')
    if payload.revision != config.revision:
        raise HTTPException(status_code=409, detail='Support options changed. Close and reopen Support before sending.')
    action = next((a for a in config.actions if a.id == payload.action_id and a.type == 'email'), None)
    if action is None:
        raise HTTPException(status_code=403, detail='This support action is not available.')
    label = _kind_label(action.category)
    display = (user.display_name or "").strip() or user.email
    urgency = int(payload.urgency)
    urgency_label = URGENCY_LABELS.get(urgency, str(urgency))
    inbox = str(action.recipient)
    pname = product_name()
    mail_subject = f"[{pname} {label}] [U{urgency}] {subject}"
    body_text = (
        f"{label}\n"
        f"{'=' * len(label)}\n\n"
        f"From: {display} <{user.email}>\n"
        f"User id: {user.id}\n"
        f"Initials: {user.initials}\n"
        f"Job title: {(user.job_title or '').strip() or '-'}\n"
        f"Phone: {phone or '-'}\n"
        f"Urgency: {urgency}/5 ({urgency_label})\n\n"
        f"Subject: {subject}\n\n"
        f"{message}\n"
    )

    try:
        send_firm_email(
            db,
            FirmEmailMessage(
                to_email=inbox,
                subject=mail_subject,
                body_text=body_text,
            ),
        )
    except Exception as e:
        log.exception("support ticket send failed user=%s", user.email)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Could not send the ticket e-mail. Please try again later.",
        ) from e

    log_event(
        db,
        actor_user_id=user.id,
        action="support.ticket.submit",
        entity_type="support_ticket",
        entity_id=None,
        meta={
            "kind": action.category,
            "action_id": action.id,
            "package_id": package_id,
            "provider": config.provider,
            "support_revision": config.revision,
            "subject": subject[:120],
            "urgency": urgency,
            "phone_provided": bool(phone),
        },
    )
    db.commit()
    return SupportTicketOut()
