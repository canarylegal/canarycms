"""Tell staff when anticipated payments or pending invoices are approved or rejected.

Delivery follows each person's notification choice (e-mail, in-app, or both).
"""

from __future__ import annotations

import uuid

from sqlalchemy.orm import Session

from app.alert_dispatch import AlertKind
from app.models import Case, User
from app.portal_notifications import deliver_staff_alert, list_menu_recipient_users


def _user_label(user: User | None) -> str:
    if user is None:
        return "A colleague"
    return (user.display_name or user.email or "A colleague").strip()


def _format_gbp(pence: int) -> str:
    return f"£{pence / 100:.2f}"


def _case_labels(db: Session, case_id: uuid.UUID) -> tuple[str, str]:
    case = db.get(Case, case_id)
    if case is None:
        return "", ""
    return (case.case_number or "").strip(), (case.title or "").strip()


def _recipient_ids(
    db: Session,
    case_id: uuid.UUID,
    menu_key: str,
    process_owner_id: uuid.UUID | None,
    legacy_ids: list[uuid.UUID | None],
) -> list[uuid.UUID]:
    chosen = list_menu_recipient_users(db, case_id, menu_key, process_owner_id)
    if chosen is None:
        return [uid for uid in legacy_ids if uid is not None]
    return [user.id for user in chosen]


def _notify_user(
    db: Session,
    *,
    recipient_user_id: uuid.UUID | None,
    actor: User,
    kind: AlertKind,
    context: dict[str, str],
    case_id: uuid.UUID,
    event_key: str,
    title: str,
    message: str,
) -> None:
    if recipient_user_id is None or recipient_user_id == actor.id:
        return
    recipient = db.get(User, recipient_user_id)
    if recipient is None or not recipient.is_active:
        return
    deliver_staff_alert(
        db,
        recipient,
        kind=kind,
        event_key=event_key,
        case_id=case_id,
        actor_id=actor.id,
        title=title,
        message=message,
        context={**context, "staff_name": _user_label(recipient)},
    )


def notify_anticipated_payment_approved(
    db: Session,
    *,
    case_id: uuid.UUID,
    event_key: str,
    poster_user_id: uuid.UUID | None,
    actor: User,
    description: str,
    amount_pence: int,
    reference: str | None,
) -> None:
    case_number, matter_title = _case_labels(db, case_id)
    label = (description or "").strip() or "Anticipated payment"
    amount = _format_gbp(amount_pence)
    decider = _user_label(actor)
    for recipient_id in _recipient_ids(
        db, case_id, "anticipated_payments", poster_user_id, [poster_user_id]
    ):
        _notify_user(
        db,
        case_id=case_id,
        event_key=event_key,
        recipient_user_id=recipient_id,
        actor=actor,
        kind=AlertKind.anticipated_payment_approved,
        title="Anticipated payment accepted",
        message=f"{decider} accepted {label} ({amount}).",
        context={
            "decider_name": decider,
            "case_number": case_number,
            "matter_label": matter_title or case_number or "your matter",
            "description": label,
            "amount_gbp": amount,
            "reference": (reference or "").strip(),
        },
    )


def notify_anticipated_payment_amended(
    db: Session,
    *,
    case_id: uuid.UUID,
    event_key: str,
    actor: User,
    poster_user_id: uuid.UUID,
    description: str,
    amount_pence: int,
    reference: str | None,
) -> None:
    case = db.get(Case, case_id)
    if case is None:
        return
    case_number, matter_title = _case_labels(db, case_id)
    poster = db.get(User, poster_user_id)
    label = (description or "").strip() or "Anticipated payment"
    amount = _format_gbp(amount_pence)
    editor = _user_label(actor)
    poster_name = _user_label(poster)
    legacy_ids = (
        [case.fee_earner_user_id]
        if case.fee_earner_user_id and actor.id != case.fee_earner_user_id
        else []
    )
    for recipient_id in _recipient_ids(
        db, case_id, "anticipated_payments", poster_user_id, legacy_ids
    ):
        _notify_user(
        db,
        case_id=case_id,
        event_key=event_key,
        recipient_user_id=recipient_id,
        actor=actor,
        kind=AlertKind.anticipated_payment_amended,
        title="Anticipated payment amended",
        message=f"{editor} amended {label} ({amount}), posted by {poster_name}.",
        context={
            "editor_name": editor,
            "poster_name": poster_name,
            "case_number": case_number,
            "matter_label": matter_title or case_number or "your matter",
            "description": label,
            "amount_gbp": amount,
            "reference": (reference or "").strip(),
        },
    )


def notify_anticipated_payment_rejected(
    db: Session,
    *,
    case_id: uuid.UUID,
    event_key: str,
    poster_user_id: uuid.UUID | None,
    actor: User,
    description: str,
    amount_pence: int,
    reference: str | None,
    comment: str | None,
) -> None:
    case_number, matter_title = _case_labels(db, case_id)
    label = (description or "").strip() or "Anticipated payment"
    amount = _format_gbp(amount_pence)
    decider = _user_label(actor)
    note = (comment or "").strip()
    message = f"{decider} rejected {label} ({amount})."
    if note:
        message = f"{message} Comment: {note}"
    for recipient_id in _recipient_ids(
        db, case_id, "anticipated_payments", poster_user_id, [poster_user_id]
    ):
        _notify_user(
        db,
        case_id=case_id,
        event_key=event_key,
        recipient_user_id=recipient_id,
        actor=actor,
        kind=AlertKind.anticipated_payment_rejected,
        title="Anticipated payment rejected",
        message=message,
        context={
            "decider_name": decider,
            "case_number": case_number,
            "matter_label": matter_title or case_number or "your matter",
            "description": label,
            "amount_gbp": amount,
            "reference": (reference or "").strip(),
            "comment": note,
        },
    )


def notify_invoice_approved(
    db: Session,
    *,
    case_id: uuid.UUID,
    event_key: str,
    creator_user_id: uuid.UUID | None,
    actor: User,
    invoice_number: str,
    total_pence: int,
) -> None:
    case_number, matter_title = _case_labels(db, case_id)
    amount = _format_gbp(total_pence)
    decider = _user_label(actor)
    for recipient_id in _recipient_ids(db, case_id, "invoices", creator_user_id, [creator_user_id]):
        _notify_user(
        db,
        case_id=case_id,
        event_key=event_key,
        recipient_user_id=recipient_id,
        actor=actor,
        kind=AlertKind.invoice_approved,
        title="Invoice approved",
        message=f"{decider} approved invoice {invoice_number} ({amount}).",
        context={
            "decider_name": decider,
            "case_number": case_number,
            "matter_label": matter_title or case_number or "your matter",
            "invoice_number": invoice_number,
            "amount_gbp": amount,
        },
    )


def notify_invoice_rejected(
    db: Session,
    *,
    case_id: uuid.UUID,
    event_key: str,
    creator_user_id: uuid.UUID | None,
    actor: User,
    invoice_number: str,
    total_pence: int,
    comment: str | None,
) -> None:
    case_number, matter_title = _case_labels(db, case_id)
    amount = _format_gbp(total_pence)
    decider = _user_label(actor)
    note = (comment or "").strip()
    message = f"{decider} did not approve invoice {invoice_number} ({amount})."
    if note:
        message = f"{message} Comment: {note}"
    for recipient_id in _recipient_ids(db, case_id, "invoices", creator_user_id, [creator_user_id]):
        _notify_user(
        db,
        case_id=case_id,
        event_key=event_key,
        recipient_user_id=recipient_id,
        actor=actor,
        kind=AlertKind.invoice_rejected,
        title="Invoice not approved",
        message=message,
        context={
            "decider_name": decider,
            "case_number": case_number,
            "matter_label": matter_title or case_number or "your matter",
            "invoice_number": invoice_number,
            "amount_gbp": amount,
            "comment": note,
        },
    )
