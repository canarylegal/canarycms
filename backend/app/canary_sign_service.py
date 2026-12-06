"""Send, track, and complete Canary Sign (built-in e-sign) requests."""

from __future__ import annotations
from app.document_durability import create_document_bytes
from app.portal_notifications import deliver_staff_alert, list_portal_staff_recipient_users

import hashlib
import json
import logging
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.alert_dispatch import (
    AlertKind,
    portal_public_url,
)
from app.audit import log_event
from app.canary_sign_certificate import (
    CONSENT_VERSION,
    CertificateEvent,
    CertificateSigner,
    build_audit_certificate_pdf,
)
from app.canary_sign_pdf import (
    ensure_snapshot_pdf_bytes,
    extract_acroform_fields,
    fill_and_flatten_acroform,
    http_exception_for_pdf_prepare_failure,
    http_exception_for_pdf_snapshot_failure,
    strip_acroform_fields,
    stamp_from_field_value,
    stamp_signed_pdf,
    validate_visible_signature_png,
)
from app.deps import get_case_if_accessible
from app.file_storage import FILES_ROOT, ensure_files_root
from app.models import (
    CanarySignAuditEvent,
    CanarySignAuditEventType,
    CanarySignField,
    CanarySignFieldType,
    CanarySignOrderMode,
    CanarySignRecipient,
    CanarySignRecipientStatus,
    CanarySignRequest,
    CanarySignStatus,
    Case,
    CaseContact,
    CaseNote,
    File as DbFile,
    FileCategory,
    FirmSettings,
    NotificationAttempt,
    NotificationOutbox,
    User,
)
from app.portal_activity import log_portal_activity
from app.portal_branding import firm_display_name
from app.portal_case import require_case_portal_enabled
from app.portal_service import (
    client_matter_description,
)

log = logging.getLogger(__name__)

_DEFAULT_EXPIRES_DAYS = 14
_FIELD_TYPES = {t.value: t for t in CanarySignFieldType}


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _sign_link(sign_token: str) -> str:
    base = portal_public_url().rstrip("/")
    return f"{base}/s/{sign_token}"


def _aware(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def active_signing_for_file(db: Session, file_id: uuid.UUID) -> CanarySignRequest | None:
    return db.execute(
        select(CanarySignRequest)
        .where(
            CanarySignRequest.source_file_id == file_id,
            CanarySignRequest.status == CanarySignStatus.pending,
        )
        .order_by(CanarySignRequest.created_at.desc())
        .limit(1)
    ).scalar_one_or_none()


def signing_request_file_list_item(req: CanarySignRequest) -> dict[str, Any]:
    return {
        "id": str(req.id),
        "case_id": str(req.case_id),
        "source_file_id": str(req.source_file_id) if req.source_file_id else None,
        "status": req.status.value,
        "status_detail": req.status_detail,
    }


def _recipients_for_request(
    db: Session, request_id: uuid.UUID
) -> list[CanarySignRecipient]:
    return list(
        db.execute(
            select(CanarySignRecipient)
            .execution_options(populate_existing=True)
            .where(CanarySignRecipient.signing_request_id == request_id)
            .order_by(CanarySignRecipient.routing_order, CanarySignRecipient.created_at)
        )
        .scalars()
        .all()
    )


def _fields_for_request(db: Session, request_id: uuid.UUID) -> list[CanarySignField]:
    return list(
        db.execute(
            select(CanarySignField).execution_options(populate_existing=True)
            .where(CanarySignField.signing_request_id == request_id)
            .order_by(CanarySignField.sort_order)
        )
        .scalars()
        .all()
    )


def signing_request_out(
    db: Session,
    req: CanarySignRequest,
    *,
    delivery_history=None,
    include_field_values: bool = True,
) -> dict[str, Any]:
    from app.canary_sign_delivery import staff_delivery_history, staff_recipient_delivery

    recipients = _recipients_for_request(db, req.id)
    fields = _fields_for_request(db, req.id)
    if delivery_history is None:
        delivery_history = staff_delivery_history(db, req.case_id, request_id=req.id)
    current_order = _next_sequential_order(recipients) if req.order_mode == CanarySignOrderMode.sequential else None
    now = utcnow()
    source_name = ""
    source = db.get(DbFile, req.source_file_id)
    if source:
        source_name = source.original_filename or ""
    return {
        "id": str(req.id),
        "case_id": str(req.case_id),
        "source_file_id": str(req.source_file_id),
        "source_filename": source_name,
        "snapshot_pdf_file_id": str(req.snapshot_pdf_file_id) if req.snapshot_pdf_file_id else None,
        "signed_file_id": str(req.signed_file_id) if req.signed_file_id else None,
        "certificate_file_id": str(req.certificate_file_id) if req.certificate_file_id else None,
        "subject": req.subject,
        "status": req.status.value,
        "status_detail": req.status_detail,
        "order_mode": req.order_mode.value,
        "expires_at": req.expires_at.isoformat() if req.expires_at else None,
        "completed_at": req.completed_at.isoformat() if req.completed_at else None,
        "voided_at": req.voided_at.isoformat() if req.voided_at else None,
        "created_at": req.created_at.isoformat() if req.created_at else None,
        "has_fillable_form": bool(getattr(req, "has_fillable_form", False)),
        "form_locked_by_recipient_id": str(req.form_locked_by_recipient_id)
        if getattr(req, "form_locked_by_recipient_id", None)
        else None,
        "form_completed_at": req.form_completed_at.isoformat()
        if getattr(req, "form_completed_at", None)
        else None,
        "recipients": [
            {
                "id": str(r.id),
                "name": r.name,
                "email": r.email,
                "routing_order": r.routing_order,
                "status": r.status.value,
                "decline_reason": r.decline_reason,
                "signed_at": r.signed_at.isoformat() if r.signed_at else None,
                "viewed_at": r.viewed_at.isoformat() if r.viewed_at else None,
                "contact_id": str(r.contact_id) if r.contact_id else None,
                "case_contact_id": str(r.case_contact_id) if r.case_contact_id else None,
                "delivery": staff_recipient_delivery(
                    req, r, delivery_history.get((req.id, r.id), ()),
                    current_order=current_order, now=now,
                ),
            }
            for r in recipients
        ],
        "fields": [_field_out(f, include_value=include_field_values) for f in fields],
    }


def _field_out(f: CanarySignField, *, include_value: bool = True) -> dict[str, Any]:
    return {
        "id": str(f.id),
        "recipient_id": str(f.recipient_id),
        "field_type": f.field_type.value,
        "label": f.label,
        "required": bool(f.required),
        "sort_order": f.sort_order,
        "placement_mode": f.placement_mode,
        "page": f.page,
        "x_pct": f.x_pct,
        "y_pct": f.y_pct,
        "w_pct": f.w_pct,
        "h_pct": f.h_pct,
        "value": f.value if include_value else None,
        "filled_at": f.filled_at.isoformat() if f.filled_at else None,
    }


def _add_audit(
    db: Session,
    *,
    req: CanarySignRequest,
    event_type: CanarySignAuditEventType,
    recipient_id: uuid.UUID | None = None,
    detail: dict[str, Any] | None = None,
    ip: str | None = None,
    user_agent: str | None = None,
    event_id: uuid.UUID | None = None,
    created_at: datetime | None = None,
) -> None:
    db.add(
        CanarySignAuditEvent(
            id=event_id or uuid.uuid4(),
            signing_request_id=req.id,
            recipient_id=recipient_id,
            event_type=event_type,
            detail=detail,
            ip=(ip or None) and str(ip)[:64],
            user_agent=(user_agent or None) and str(user_agent)[:500],
            created_at=created_at if created_at is not None else utcnow(),
        )
    )


def _lock_request(db: Session, req: CanarySignRequest) -> CanarySignRequest:
    """Serialize transitions before inspecting state, including stale ORM instances."""
    with db.no_autoflush:
        return db.execute(
            select(CanarySignRequest)
            .where(CanarySignRequest.id == req.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).scalar_one()


def _refresh_recipient(
    db: Session, req: CanarySignRequest, recipient: CanarySignRecipient
) -> None:
    db.refresh(recipient)
    principal = db.info.get("portal_session")
    if principal and principal.invitation and principal.resource_kind == "sign" and principal.resource_id != str(recipient.id):
        raise HTTPException(403, "This invitation is limited to its signing recipient")
    if recipient.signing_request_id != req.id:
        raise HTTPException(
            status_code=403, detail="Not a recipient on this signing request"
        )


def mark_expired_if_needed(db: Session, req: CanarySignRequest) -> CanarySignRequest:
    if req.status != CanarySignStatus.pending:
        return req
    expires = _aware(req.expires_at)
    if expires is None or expires > utcnow():
        return req
    from app.portal_policy import authorize

    authorize(db, req.case_id, signing_request_id=req.id, lock=True)
    req = _lock_request(db, req)
    if req.status != CanarySignStatus.pending or not req.expires_at or _aware(req.expires_at) > utcnow():
        return req
    req.status = CanarySignStatus.expired
    req.status_detail = "Expired"
    req.updated_at = utcnow()
    db.add(req)
    _add_audit(
        db,
        req=req,
        event_type=CanarySignAuditEventType.expired,
        detail={"expires_at": expires.isoformat()},
    )
    db.commit()
    db.refresh(req)
    return req


def _save_case_file(
    db: Session,
    *,
    case_id: uuid.UUID,
    owner_id: uuid.UUID,
    folder_path: str,
    filename: str,
    mime_type: str,
    raw: bytes,
    category: FileCategory = FileCategory.case_document,
    parent_file_id: uuid.UUID | None = None,
) -> DbFile:
    ensure_files_root()
    file_id = uuid.uuid4()
    paths = create_document_bytes(raw, root=FILES_ROOT, file_id=file_id, filename=filename)
    now = utcnow()
    row = DbFile(
        id=file_id,
        case_id=case_id,
        owner_id=owner_id,
        category=category,
        storage_path=paths.rel_path,
        folder_path=folder_path,
        parent_file_id=parent_file_id,
        original_filename=filename,
        mime_type=mime_type,
        size_bytes=len(raw),
        checksum=paths.checksum,
        version=1,
        is_pinned=False,
        created_at=now,
        updated_at=now,
    )
    db.add(row)
    db.flush()
    return row


def _parse_field_specs(
    db: Session,
    *,
    request_id: uuid.UUID,
    recipients: list[CanarySignRecipient],
    fields_specs: list[dict[str, Any]] | None,
) -> list[CanarySignField]:
    if not fields_specs:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Place at least one field on the document before sending",
        )

    by_id = {str(r.id): r for r in recipients}
    by_order = {r.routing_order: r for r in recipients}
    fields = []
    for idx, spec in enumerate(fields_specs):
        ft_raw = str(spec.get("field_type") or "").strip().lower()
        if ft_raw not in _FIELD_TYPES:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Invalid field_type: {ft_raw}")
        recip = None
        rid = spec.get("recipient_id")
        if rid:
            recip = by_id.get(str(rid))
        if recip is None and spec.get("routing_order") is not None:
            recip = by_order.get(int(spec["routing_order"]))
        if recip is None and len(recipients) == 1:
            recip = recipients[0]
        if recip is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Each field needs a recipient")
        placement = str(spec.get("placement_mode") or "fixed").strip().lower()
        if placement != "fixed":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Fields must be placed by the sender (placement_mode=fixed)",
            )
        page = spec.get("page")
        x_pct = spec.get("x_pct")
        y_pct = spec.get("y_pct")
        w_pct = spec.get("w_pct")
        h_pct = spec.get("h_pct")
        if page is None or x_pct is None or y_pct is None or w_pct is None or h_pct is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Each field requires page, x_pct, y_pct, w_pct, h_pct",
            )
        fields.append(
            CanarySignField(
                id=uuid.uuid4(),
                signing_request_id=request_id,
                recipient_id=recip.id,
                field_type=_FIELD_TYPES[ft_raw],
                label=(str(spec.get("label") or "").strip() or None),
                required=bool(spec.get("required", True)),
                sort_order=int(spec.get("sort_order") if spec.get("sort_order") is not None else idx),
                placement_mode="fixed",
                page=int(page),
                x_pct=float(x_pct),
                y_pct=float(y_pct),
                w_pct=float(w_pct),
                h_pct=float(h_pct),
            )
        )

    for r in recipients:
        theirs = [f for f in fields if f.recipient_id == r.id]
        if not theirs:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Place at least one field for signer {r.name or r.email}",
            )
        if not any(f.field_type in (CanarySignFieldType.signature, CanarySignFieldType.initials) for f in theirs):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Place a signature field for signer {r.name or r.email}",
            )
    return fields


def _default_fields_for_recipient(recipient_id: uuid.UUID, request_id: uuid.UUID) -> list[CanarySignField]:
    """Legacy helper retained for tests; new sends require sender-placed fixed fields."""
    specs = [
        (CanarySignFieldType.signature, "Signature", 0),
        (CanarySignFieldType.printed_name, "Printed name", 1),
        (CanarySignFieldType.date, "Date", 2),
    ]
    out: list[CanarySignField] = []
    for ft, label, sort in specs:
        out.append(
            CanarySignField(
                id=uuid.uuid4(),
                signing_request_id=request_id,
                recipient_id=recipient_id,
                field_type=ft,
                label=label,
                required=True,
                sort_order=sort,
                placement_mode="fixed",
                page=1,
                x_pct=10.0,
                y_pct=78.0 + sort * 6,
                w_pct=30.0 if ft == CanarySignFieldType.signature else 28.0,
                h_pct=8.0 if ft == CanarySignFieldType.signature else 5.0,
            )
        )
    return out


def send_signing_request(
    db: Session,
    *,
    case_id: uuid.UUID,
    actor: User,
    source_file_id: uuid.UUID,
    subject: str,
    recipient_specs: list[dict[str, Any]],
    order_mode: CanarySignOrderMode = CanarySignOrderMode.parallel,
    expires_in_days: int = _DEFAULT_EXPIRES_DAYS,
    fields_specs: list[dict[str, Any]] | None = None,
    supersedes_id: uuid.UUID | None = None,
    retain_fillable_form: bool | None = None,
    operation_key: uuid.UUID | None = None,
) -> CanarySignRequest:
    from app.portal_case import firm_canary_sign_enabled

    if not firm_canary_sign_enabled(db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Canary Sign is turned off for this firm.",
        )
    require_case_portal_enabled(db, case_id)

    if not recipient_specs:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one recipient is required",
        )
    if expires_in_days < 1 or expires_in_days > 365:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="expires_in_days must be between 1 and 365",
        )

    from app.document_invitation_access import recipient as resolve_document_recipient
    validated_specs = []
    seen_contacts = set()
    for spec in recipient_specs:
        try:
            cid = uuid.UUID(str(spec["contact_id"])) if spec.get("contact_id") else None
            ccid = uuid.UUID(str(spec["case_contact_id"])) if spec.get("case_contact_id") else None
        except ValueError as exc:
            raise HTTPException(400, "Invalid matter contact") from exc
        cc, contact, email = resolve_document_recipient(db, case_id, cid, ccid)
        if spec.get("email") and str(spec["email"]).strip().lower() != email:
            raise HTTPException(400, "Recipient email must match the matter contact")
        if contact.id in seen_contacts:
            raise HTTPException(400, "A contact may appear only once on a signing request")
        seen_contacts.add(contact.id)
        validated_specs.append({**spec, "contact_id":contact.id, "case_contact_id":cc.id,
            "email":email, "name":cc.name or contact.name})
    recipient_specs = validated_specs

    from app.canary_sign_delivery import operation, fingerprint
    operation_payload = dict(case_id=case_id, source_file_id=source_file_id, subject=subject,
        recipient_specs=recipient_specs, order_mode=order_mode.value, expires_in_days=expires_in_days,
        fields_specs=fields_specs, supersedes_id=supersedes_id, retain_fillable_form=retain_fillable_form)
    operation_id, replay = operation(db, operation_key, actor.id, operation_payload)
    if replay is not None:
        return replay
    source = db.scalar(select(DbFile).where(DbFile.id == source_file_id).with_for_update(key_share=True))
    if not source or source.case_id != case_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="File not found"
        )
    if source.category == FileCategory.system:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot sign system items"
        )
    if getattr(source, "oo_compose_pending", False):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Save and close the document in the editor before sending for signature.",
        )

    existing = active_signing_for_file(db, source_file_id)
    if existing and (not supersedes_id or existing.id != supersedes_id):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This document already has a pending Canary Sign request. Void it or amend and re-send.",
        )

    subj = (subject or "").strip() or (source.original_filename or "Please sign")
    now = utcnow()
    req = CanarySignRequest(
        id=uuid.uuid4(),
        case_id=case_id,
        source_file_id=source_file_id,
        sent_by_user_id=actor.id,
        supersedes_id=supersedes_id,
        subject=subj[:500],
        status=CanarySignStatus.pending,
        order_mode=order_mode,
        expires_at=now + timedelta(days=int(expires_in_days)),
        created_at=now,
        updated_at=now,
    )
    db.add(req)
    db.flush()

    # Snapshot PDF (system file)
    try:
        pdf_bytes = ensure_snapshot_pdf_bytes(
            db,
            source,
            actor,
            conversion_key=f"canary-sign-{req.id}",
        )
    except Exception as e:
        log.exception("Canary Sign PDF snapshot failed")
        raise http_exception_for_pdf_snapshot_failure(e) from e

    detected_fields = extract_acroform_fields(pdf_bytes)
    if detected_fields:
        if retain_fillable_form is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    "This PDF has fillable form fields. Choose whether to keep them "
                    "(retain_fillable_form=true) or remove them (retain_fillable_form=false)."
                ),
            )
        if retain_fillable_form:
            req.has_fillable_form = True
        else:
            try:
                pdf_bytes = strip_acroform_fields(pdf_bytes)
            except Exception as e:
                log.exception("Failed to strip AcroForm before Canary Sign send")
                raise http_exception_for_pdf_prepare_failure(e) from e
            req.has_fillable_form = bool(extract_acroform_fields(pdf_bytes))
            if req.has_fillable_form:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Could not fully remove fillable form fields from the PDF",
                )
    else:
        req.has_fillable_form = False

    stem = Path(source.original_filename or "document").stem or "document"
    snapshot = _save_case_file(
        db,
        case_id=case_id,
        owner_id=actor.id,
        folder_path=source.folder_path or "",
        filename=f"{stem} (Canary Sign snapshot).pdf",
        mime_type="application/pdf",
        raw=pdf_bytes,
        category=FileCategory.system,
        parent_file_id=source.id,
    )
    req.snapshot_pdf_file_id = snapshot.id
    db.add(req)

    recipients: list[CanarySignRecipient] = []
    for spec in recipient_specs:
        name = str(spec.get("name") or "").strip()
        email = str(spec.get("email") or "").strip().lower()
        if not name or not email:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Each recipient needs a name and email",
            )
        routing_order = max(1, int(spec.get("routing_order") or 1))
        case_contact_id = spec.get("case_contact_id")
        contact_id = spec.get("contact_id")
        cc_uuid = uuid.UUID(str(case_contact_id)) if case_contact_id else None
        c_uuid = uuid.UUID(str(contact_id)) if contact_id else None
        if cc_uuid and not c_uuid:
            cc_row = db.get(CaseContact, cc_uuid)
            if cc_row and cc_row.contact_id:
                c_uuid = cc_row.contact_id
        recipient = CanarySignRecipient(
            id=uuid.uuid4(),
            signing_request_id=req.id,
            case_contact_id=cc_uuid,
            contact_id=c_uuid,
            name=name,
            email=email,
            routing_order=routing_order,
            sign_token=secrets.token_urlsafe(24),
            status=CanarySignRecipientStatus.pending,
            created_at=now,
        )
        db.add(recipient)
        recipients.append(recipient)
    db.flush()

    for field in _parse_field_specs(
        db, request_id=req.id, recipients=recipients, fields_specs=fields_specs
    ):
        db.add(field)
    db.flush()

    if supersedes_id:
        old = db.scalar(select(CanarySignRequest).where(CanarySignRequest.id == supersedes_id).with_for_update().execution_options(populate_existing=True))
        if not old or old.status != CanarySignStatus.pending:
            raise HTTPException(409, "Only an active request can be amended")
        if old and (old.case_id != case_id or old.source_file_id != source_file_id):
            raise HTTPException(409, "Amended request must belong to this document and matter")
        if old and old.status == CanarySignStatus.pending:
            old.status = CanarySignStatus.voided
            old.voided_at = now
            old.status_detail = "Superseded by amended request"
            old.updated_at = now
            db.add(old)
            _add_audit(
                db,
                req=old,
                event_type=CanarySignAuditEventType.voided,
                detail={"reason": "Superseded", "superseded_by": str(req.id)},
            )

    _add_audit(
        db,
        req=req,
        event_type=CanarySignAuditEventType.created,
        detail={"subject": req.subject, "operation_fingerprint": fingerprint(operation_payload)},
        event_id=operation_id,
    )
    _add_audit(
        db,
        req=req,
        event_type=CanarySignAuditEventType.sent,
        detail={"recipient_count": len(recipients), "delivery": "queued"},
    )

    _notify_staff_sent(db, case_id, req, actor)
    _notify_recipients(db, req, recipients, kind=AlertKind.canary_sign_requested,
                       event_key=str(req.id))

    log_event(
        db,
        actor_user_id=actor.id,
        action="canary_sign.request.sent",
        entity_type="canary_sign_request",
        entity_id=str(req.id),
        meta={"case_id": str(case_id), "source_file_id": str(source_file_id)},
    )
    log_portal_activity(
        db,
        case_id=case_id,
        contact_id=recipients[0].contact_id if recipients else None,
        action="canary_sign.sent",
        summary=f"Canary Sign sent: {req.subject}",
    )
    db.commit()
    db.refresh(req)
    return req


def _notify_recipients(
    db: Session,
    req: CanarySignRequest,
    recipients: list[CanarySignRecipient],
    *,
    kind: AlertKind,
    event_key: str | None = None,
) -> None:
    from app.canary_sign_delivery import enqueue
    case = db.get(Case, req.case_id)
    matter = client_matter_description(case) if case else "your matter"
    for r in recipients:
        if r.status in (CanarySignRecipientStatus.signed, CanarySignRecipientStatus.declined):
            continue
        from app.models import NotificationOutbox
        identity = uuid.uuid5(uuid.NAMESPACE_URL,
            f"canary:sign-mail:{req.id}:{r.id}:{getattr(kind, 'value', kind)}:{event_key or str(req.id)}")
        if db.get(NotificationOutbox, identity) is not None:
            continue
        from app.document_invitation_access import recipient as resolve_document_recipient, binding
        cc, contact, email = resolve_document_recipient(db, req.case_id, r.contact_id, r.case_contact_id)
        if email != r.email.strip().lower():
            raise HTTPException(409, "Matter contact email changed; prepare a corrected signing request")
        r.case_contact_id = cc.id
        # Every delivery gets fresh, document-scoped authority. Older queued mail is invalidated.
        r.sign_token = secrets.token_urlsafe(24)
        r.document_invitation_binding = json.dumps(binding(db, req.case_id, contact.id, cc.id), sort_keys=True)
        ctx: dict[str, Any] = {
            "recipient_name": r.name,
            "document_name": req.subject,
            "matter_label": matter,
            "sign_url": _sign_link(r.sign_token),
        }
        enqueue(db, req, r, kind=kind, context=ctx, event_key=event_key or str(req.id))


def _notify_staff_sent(
    db: Session, case_id: uuid.UUID, req: CanarySignRequest, actor: User
) -> None:
    for user in list_portal_staff_recipient_users(db, case_id, actor.id):
        deliver_staff_alert(
            db,
            user,
            kind=AlertKind.canary_sign_sent_staff,
            event_key=str(req.id),
            case_id=req.case_id,
            actor_id=actor.id,
            title="Portal",
            message=f"Canary Sign sent: {req.subject}.",
            context={
                "staff_name": user.display_name or user.email,
                "document_name": req.subject,
                "sender_name": actor.display_name or actor.email,
            },
        )


def void_signing_request(
    db: Session,
    *,
    req: CanarySignRequest,
    actor: User,
    reason: str,
) -> CanarySignRequest:
    from app.portal_policy import authorize

    authorize(db, req.case_id, signing_request_id=req.id, lock=True)
    req = _lock_request(db, req)
    mark_expired_if_needed(db, req)
    if req.status != CanarySignStatus.pending:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only pending requests can be voided",
        )
    req.status = CanarySignStatus.voided
    req.voided_at = utcnow()
    req.status_detail = (reason or "Voided")[:500]
    req.updated_at = utcnow()
    db.add(req)
    _add_audit(
        db,
        req=req,
        event_type=CanarySignAuditEventType.voided,
        detail={"reason": req.status_detail},
    )
    log_event(
        db,
        actor_user_id=actor.id,
        action="canary_sign.request.voided",
        entity_type="canary_sign_request",
        entity_id=str(req.id),
        meta={"case_id": str(req.case_id), "reason": req.status_detail},
    )
    log_portal_activity(
        db,
        case_id=req.case_id,
        action="canary_sign.voided",
        summary=f"Canary Sign voided: {req.subject}",
    )
    db.commit()
    db.refresh(req)
    return req


def remind_signing_request(
    db: Session,
    *,
    req: CanarySignRequest,
    actor: User,
    recipient_ids: list[uuid.UUID] | None = None,
    operation_key: uuid.UUID | None = None,
) -> None:
    from app.canary_sign_delivery import (
        operation, fingerprint, staff_delivery_history, staff_recipient_delivery,
    )
    operation_payload = dict(request_id=str(req.id), recipients=sorted(str(r) for r in recipient_ids) if recipient_ids else None, action="remind")
    operation_id, replay = operation(db, operation_key, actor.id, operation_payload)
    if replay is not None: return
    from app.portal_policy import authorize

    authorize(db, req.case_id, signing_request_id=req.id, lock=True)
    req = _lock_request(db, req)
    mark_expired_if_needed(db, req)
    if req.status != CanarySignStatus.pending:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only pending requests can be reminded",
        )
    db.flush()
    all_recipients = _recipients_for_request(db, req.id)
    eligible_order = (
        _next_sequential_order(all_recipients)
        if req.order_mode == CanarySignOrderMode.sequential else None
    )
    history = staff_delivery_history(db, req.case_id, request_id=req.id)
    now = utcnow()
    eligible = [
        r
        for r in all_recipients
        if staff_recipient_delivery(
            req, r, history.get((req.id, r.id), ()),
            current_order=eligible_order, now=now,
        )["can_remind"]
    ]

    if recipient_ids:
        wanted = {rid for rid in recipient_ids}
        unknown = wanted - {r.id for r in all_recipients}
        if unknown:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="One or more recipients are not on this signing request.",
            )
        if wanted - {r.id for r in eligible}:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A selected recipient cannot receive a reminder. Refresh and check their signing and e-mail delivery status.",
            )
        recipients = [r for r in eligible if r.id in wanted]
    else:
        recipients = eligible

    if not recipients:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No recipients are eligible for a reminder. Check their signing and e-mail delivery status.",
        )
    event_id = operation_id or uuid.uuid4()
    _notify_recipients(db, req, recipients, kind=AlertKind.canary_sign_reminded, event_key=str(event_id))
    _add_audit(
        db,
        req=req,
        event_type=CanarySignAuditEventType.reminded,
        detail={"recipient_ids": [str(r.id) for r in recipients], "operation_fingerprint": fingerprint(operation_payload), "delivery": "queued"},
        event_id=event_id,
    )
    log_event(
        db,
        actor_user_id=actor.id,
        action="canary_sign.request.reminded",
        entity_type="canary_sign_request",
        entity_id=str(req.id),
        meta={
            "case_id": str(req.case_id),
            "recipient_ids": [str(r.id) for r in recipients],
        },
    )
    db.commit()


def _next_sequential_order(recipients: list[CanarySignRecipient]) -> int:
    unsigned = [r for r in recipients if r.status != CanarySignRecipientStatus.signed]
    if not unsigned:
        return 999
    return min(r.routing_order for r in unsigned)


def get_recipient_by_sign_token(db: Session, sign_token: str) -> CanarySignRecipient | None:
    token = (sign_token or "").strip()
    if not token:
        return None
    return db.execute(
        select(CanarySignRecipient).where(CanarySignRecipient.sign_token == token).limit(1)
    ).scalar_one_or_none()


def list_pending_for_contact(
    db: Session, contact_id: uuid.UUID
) -> list[tuple[CanarySignRequest, CanarySignRecipient]]:
    rows = db.execute(
        select(CanarySignRequest, CanarySignRecipient)
        .join(CanarySignRecipient, CanarySignRecipient.signing_request_id == CanarySignRequest.id)
        .where(
            CanarySignRecipient.contact_id == contact_id,
            CanarySignRequest.status == CanarySignStatus.pending,
            CanarySignRecipient.status.in_(
                (CanarySignRecipientStatus.pending, CanarySignRecipientStatus.viewed)
            ),
        )
        .order_by(CanarySignRequest.created_at.desc())
    ).all()
    out: list[tuple[CanarySignRequest, CanarySignRecipient]] = []
    seen: set[uuid.UUID] = set()
    for req, recip in rows:
        from app.portal_policy import visible

        if not visible(db, req.case_id, signing_request_id=req.id):
            continue
        mark_expired_if_needed(db, req)
        if req.status != CanarySignStatus.pending:
            continue
        if req.id in seen:
            continue
        seen.add(req.id)
        out.append((req, recip))
    return out


def list_for_contact(
    db: Session, contact_id: uuid.UUID
) -> list[tuple[CanarySignRequest, CanarySignRecipient]]:
    rows = db.execute(
        select(CanarySignRequest, CanarySignRecipient)
        .join(CanarySignRecipient, CanarySignRecipient.signing_request_id == CanarySignRequest.id)
        .where(CanarySignRecipient.contact_id == contact_id)
        .order_by(CanarySignRequest.created_at.desc())
    ).all()
    out: list[tuple[CanarySignRequest, CanarySignRecipient]] = []
    seen: set[uuid.UUID] = set()
    for req, recip in rows:
        from app.portal_policy import visible

        if not visible(db, req.case_id, signing_request_id=req.id):
            continue
        mark_expired_if_needed(db, req)
        if req.id in seen:
            continue
        seen.add(req.id)
        out.append((req, recip))
    return out


def _recipient_can_sign_now(db: Session, req: CanarySignRequest, recipient: CanarySignRecipient) -> bool:
    if req.status != CanarySignStatus.pending:
        return False
    if recipient.status in (CanarySignRecipientStatus.signed, CanarySignRecipientStatus.declined):
        return False
    if not _form_gate_allows(req, recipient):
        return False
    if req.order_mode != CanarySignOrderMode.sequential:
        return True
    others = _recipients_for_request(db, req.id)
    for r in others:
        if r.routing_order < recipient.routing_order and r.status != CanarySignRecipientStatus.signed:
            return False
    return True


def _form_gate_allows(req: CanarySignRequest, recipient: CanarySignRecipient) -> bool:
    """Fillable PDFs: until the form filler completes, only they (or anyone if unlocked) may proceed."""
    if not getattr(req, "has_fillable_form", False):
        return True
    if getattr(req, "form_completed_at", None) is not None:
        return True
    locker = getattr(req, "form_locked_by_recipient_id", None)
    if locker is None:
        return True
    return locker == recipient.id


def _snapshot_pdf_bytes(db: Session, req: CanarySignRequest) -> bytes:
    if not req.snapshot_pdf_file_id:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Signing snapshot missing",
        )
    row = db.get(DbFile, req.snapshot_pdf_file_id)
    if not row:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Signing snapshot missing",
        )
    ensure_files_root()
    abs_path = (FILES_ROOT / row.storage_path).resolve()
    if not abs_path.is_file():
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Signing snapshot missing on disk",
        )
    return _verified_pdf_bytes(row, abs_path)


def list_form_fields_for_request(
    db: Session, req: CanarySignRequest
) -> list[dict[str, Any]]:
    if not getattr(req, "has_fillable_form", False):
        return []
    try:
        return extract_acroform_fields(_snapshot_pdf_bytes(db, req))
    except HTTPException:
        raise
    except Exception:
        log.exception("AcroForm extract failed for %s", req.id)
        return []


def claim_form_lock(
    db: Session,
    req: CanarySignRequest,
    recipient: CanarySignRecipient,
    *,
    ip: str | None = None,
    ua: str | None = None,
) -> CanarySignRequest:
    from app.portal_policy import authorize

    authorize(db, req.case_id, signing_request_id=req.id, lock=True)
    req = _lock_request(db, req)
    _refresh_recipient(db, req, recipient)
    mark_expired_if_needed(db, req)
    if req.status != CanarySignStatus.pending:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This signing request is no longer active",
        )
    if not req.has_fillable_form:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This document has no fillable form fields",
        )
    if req.form_completed_at is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The form has already been completed",
        )
    if recipient.status in (
        CanarySignRecipientStatus.signed,
        CanarySignRecipientStatus.declined,
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot lock the form"
        )
    if (
        req.form_locked_by_recipient_id
        and req.form_locked_by_recipient_id != recipient.id
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Another recipient has already locked this form for editing",
        )
    if req.form_locked_by_recipient_id == recipient.id:
        return req

    # Respect sequential signing order when claiming the shared form
    if req.order_mode == CanarySignOrderMode.sequential:
        others = _recipients_for_request(db, req.id)
        for r in others:
            if (
                r.routing_order < recipient.routing_order
                and r.status != CanarySignRecipientStatus.signed
            ):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="It is not your turn to act on this request yet",
                )

    now = utcnow()
    req.form_locked_by_recipient_id = recipient.id
    req.form_locked_at = now
    req.updated_at = now
    db.add(req)
    _add_audit(
        db,
        req=req,
        event_type=CanarySignAuditEventType.form_locked,
        recipient_id=recipient.id,
        detail={"name": recipient.name},
        ip=ip,
        user_agent=ua,
    )
    db.commit()
    db.refresh(req)
    return req


def save_form_responses(
    db: Session,
    req: CanarySignRequest,
    recipient: CanarySignRecipient,
    responses: dict[str, Any],
    *,
    ip: str | None = None,
    ua: str | None = None,
) -> CanarySignRequest:
    from app.portal_policy import authorize

    authorize(db, req.case_id, signing_request_id=req.id, lock=True)
    req = _lock_request(db, req)
    _refresh_recipient(db, req, recipient)
    mark_expired_if_needed(db, req)
    if req.status != CanarySignStatus.pending:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This signing request is no longer active",
        )
    if not req.has_fillable_form:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This document has no fillable form fields",
        )
    if req.form_locked_by_recipient_id != recipient.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not hold the form lock",
        )
    if req.form_completed_at is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The form has already been completed",
        )
    if not isinstance(responses, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="responses must be an object",
        )

    known = {f["name"] for f in list_form_fields_for_request(db, req)}
    cleaned: dict[str, Any] = {}
    for key, value in responses.items():
        name = str(key).strip()
        if not name or (known and name not in known):
            continue
        if isinstance(value, bool) or value is None:
            cleaned[name] = value
        else:
            cleaned[name] = str(value)

    req.form_responses = cleaned
    req.updated_at = utcnow()
    db.add(req)
    _add_audit(
        db,
        req=req,
        event_type=CanarySignAuditEventType.form_filled,
        recipient_id=recipient.id,
        detail={"field_count": len(cleaned)},
        ip=ip,
        user_agent=ua,
    )
    db.commit()
    db.refresh(req)
    return req


def portal_signing_view(
    db: Session,
    req: CanarySignRequest,
    *,
    contact_id: uuid.UUID | None = None,
    recipient: CanarySignRecipient | None = None,
) -> dict[str, Any]:
    mark_expired_if_needed(db, req)
    recipients = _recipients_for_request(db, req.id)
    mine = recipient
    if mine is None and contact_id is not None:
        mine = next((r for r in recipients if r.contact_id == contact_id), None)
    if mine is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not a recipient on this signing request")
    fields = [f for f in _fields_for_request(db, req.id) if f.recipient_id == mine.id]
    # A finished signer sees the receipt, which does not draw the signature picture.
    include_field_values = mine.status not in (
        CanarySignRecipientStatus.signed,
        CanarySignRecipientStatus.declined,
    )
    case = db.get(Case, req.case_id)
    form_fields = list_form_fields_for_request(db, req) if req.has_fillable_form else []
    locker_id = req.form_locked_by_recipient_id
    locker = next((r for r in recipients if r.id == locker_id), None) if locker_id else None
    i_hold_lock = bool(locker_id and locker_id == mine.id)
    form_completed = req.form_completed_at is not None
    can_edit_form = bool(
        req.has_fillable_form
        and req.status == CanarySignStatus.pending
        and not form_completed
        and (locker_id is None or i_hold_lock)
        and mine.status not in (CanarySignRecipientStatus.signed, CanarySignRecipientStatus.declined)
    )
    return {
        "id": str(req.id),
        "subject": req.subject,
        "status": req.status.value,
        "status_detail": req.status_detail,
        "order_mode": req.order_mode.value,
        "expires_at": req.expires_at.isoformat() if req.expires_at else None,
        "completed_at": req.completed_at.isoformat() if req.completed_at else None,
        "can_sign": _recipient_can_sign_now(db, req, mine),
        "recipient_id": str(mine.id),
        "recipient_name": mine.name,
        "recipient_status": mine.status.value,
        "recipient_signed_at": mine.signed_at.isoformat() if mine.signed_at else None,
        "sign_token": mine.sign_token,
        "matter_label": client_matter_description(case) if case else "",
        "case_id": str(req.case_id),
        "fields": [_field_out(f, include_value=include_field_values) for f in fields],
        "disclaimer": (
            "By signing you agree that this electronic signature is intended as your signature "
            "for this document under the law of England and Wales."
        ),
        "has_fillable_form": bool(req.has_fillable_form),
        "form_fields": form_fields,
        "form_responses": req.form_responses or {},
        "form_locked": locker_id is not None,
        "form_locked_by_recipient_id": str(locker_id) if locker_id else None,
        "form_locked_by_name": locker.name if locker else None,
        "form_lock_held_by_me": i_hold_lock,
        "form_completed": form_completed,
        "can_edit_form": can_edit_form,
        "can_claim_form_lock": bool(
            req.has_fillable_form
            and not form_completed
            and locker_id is None
            and mine.status not in (CanarySignRecipientStatus.signed, CanarySignRecipientStatus.declined)
            and _form_gate_allows(req, mine)
        ),
        "has_signed_document": bool(req.signed_file_id),
        "has_certificate": bool(req.certificate_file_id),
        "signers": [
            {
                "name": r.name,
                "email": r.email or "",
                "status": r.status.value,
                "signed_at": r.signed_at.isoformat() if r.signed_at else None,
            }
            for r in recipients
        ],
    }


def record_view(
    db: Session,
    req: CanarySignRequest,
    recipient: CanarySignRecipient,
    *,
    ip: str | None = None,
    ua: str | None = None,
    commit: bool = True,
) -> None:
    from app.portal_policy import authorize

    authorize(db, req.case_id, signing_request_id=req.id, lock=True)
    req = _lock_request(db, req)
    _refresh_recipient(db, req, recipient)
    mark_expired_if_needed(db, req)
    if req.status != CanarySignStatus.pending:
        return
    if recipient.status == CanarySignRecipientStatus.pending:
        recipient.status = CanarySignRecipientStatus.viewed
        recipient.viewed_at = utcnow()
        db.add(recipient)
        _add_audit(
            db,
            req=req,
            event_type=CanarySignAuditEventType.viewed,
            recipient_id=recipient.id,
            ip=ip,
            user_agent=ua,
        )
        if commit:
            db.commit()


def _validate_field_value(field: CanarySignField, value: dict[str, Any] | None) -> dict[str, Any]:
    if value is None:
        value = {}
    if not isinstance(value, dict):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Field value must be an object")
    ft = field.field_type
    if ft in (CanarySignFieldType.signature, CanarySignFieldType.initials):
        image = value.get("image_b64") or value.get("png_b64")
        text = value.get("text")
        if image or value.get("mode") == "draw":
            try:
                validate_visible_signature_png(image)
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Add a visible mark for {field.label or ft.value}, or use Type.",
                ) from exc
        elif field.required and (not isinstance(text, str) or not text.strip()):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Missing {ft.value}")
    elif ft == CanarySignFieldType.checkbox:
        if field.required and "checked" not in value:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Missing checkbox value")
    else:
        if field.required and not str(value.get("text") or "").strip():
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Missing {ft.value}")
    return value


def _merge_form_answers(saved: dict | None, supplied: dict | None) -> dict:
    """Use the same canonical merge for first submission and an unchanged retry."""
    merged = dict(saved or {})
    if isinstance(supplied, dict):
        for key, value in supplied.items():
            name = str(key).strip()
            if name:
                merged[name] = (
                    value if isinstance(value, bool) or value is None else str(value)
                )
    return merged


def submit_signature(
    db: Session,
    req: CanarySignRequest,
    recipient: CanarySignRecipient,
    *,
    field_values: dict[str, Any],
    ip: str | None = None,
    ua: str | None = None,
    consent: bool = True,
    form_responses: dict[str, Any] | None = None,
    consent_version: str | None = None,
    access_method: str | None = None,
) -> CanarySignRequest:
    from app.portal_policy import authorize

    authorize(db, req.case_id, signing_request_id=req.id, lock=True)
    req = _lock_request(db, req)
    _refresh_recipient(db, req, recipient)
    mark_expired_if_needed(db, req)
    if recipient.status == CanarySignRecipientStatus.signed and req.status in (
        CanarySignStatus.pending,
        CanarySignStatus.completed,
    ):
        fields = [
            f for f in _fields_for_request(db, req.id) if f.recipient_id == recipient.id
        ]
        expected = {str(f.id): f.value for f in fields if f.value is not None}
        replay_values = {
            key: {k: v for k, v in value.items() if k not in ("page", "x_pct", "y_pct", "w_pct", "h_pct")}
            if isinstance(value, dict) else value
            for key, value in field_values.items()
        }
        if (
            not consent
            or replay_values != expected
            or (
                form_responses is not None
                and _merge_form_answers(req.form_responses, form_responses)
                != (req.form_responses or {})
            )
        ):
            raise HTTPException(
                status_code=409,
                detail="This recipient has already signed with different values",
            )
        recipients = _recipients_for_request(db, req.id)
        if req.status == CanarySignStatus.pending and all(
            r.status == CanarySignRecipientStatus.signed for r in recipients
        ):
            complete_signing_request(db, req)
        return req
    if req.status != CanarySignStatus.pending:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This signing request is no longer active",
        )
    if not consent:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Consent is required to sign",
        )
    if not _recipient_can_sign_now(db, req, recipient):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "It is not your turn to sign yet"
                if req.order_mode == CanarySignOrderMode.sequential
                else "Cannot sign"
            ),
        )

    now = utcnow()

    # Fillable PDF gate: locker must supply/save form answers and mark form complete on their sign
    if req.has_fillable_form:
        if req.form_completed_at is None:
            if req.form_locked_by_recipient_id != recipient.id:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="The fillable form must be completed by the recipient who locked it before others can sign",
                )
            merged = _merge_form_answers(req.form_responses, form_responses)
            req.form_responses = merged
            req.form_completed_at = now
            req.updated_at = now
            db.add(req)
            _add_audit(
                db,
                req=req,
                event_type=CanarySignAuditEventType.form_filled,
                recipient_id=recipient.id,
                detail={"field_count": len(merged), "completed": True},
                ip=ip,
                user_agent=ua,
            )

    fields = [
        f for f in _fields_for_request(db, req.id) if f.recipient_id == recipient.id
    ]
    by_id = {str(f.id): f for f in fields}

    for field in fields:
        raw = field_values.get(str(field.id))
        if raw is None and field.required:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Missing value for field {field.label or field.field_type.value}",
            )
        if raw is None:
            continue
        if not isinstance(raw, dict):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid field value"
            )
        value = _validate_field_value(field, raw)
        if (
            field.page is None
            or field.x_pct is None
            or field.y_pct is None
            or field.w_pct is None
            or field.h_pct is None
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Field {field.label or field.field_type.value} has no placement; ask the sender to amend and re-send",
            )
        stored = {
            k: v
            for k, v in value.items()
            if k not in ("page", "x_pct", "y_pct", "w_pct", "h_pct")
        }
        field.value = stored
        field.filled_at = now
        db.add(field)

    for key in field_values:
        if str(key) not in by_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=f"Unknown field {key}"
            )

    recipient.status = CanarySignRecipientStatus.signed
    recipient.signed_at = now
    recipient.signed_ip = (ip or "")[:64] or None
    recipient.signed_user_agent = (ua or "")[:500] or None
    if recipient.viewed_at is None:
        recipient.viewed_at = now
    db.add(recipient)
    evidence = {"name": recipient.name}
    if consent_version == CONSENT_VERSION:
        evidence["consent_version"] = CONSENT_VERSION
    if access_method in ("signing invitation", "client portal session"):
        evidence["access_method"] = access_method
    _add_audit(
        db,
        req=req,
        event_type=CanarySignAuditEventType.signed,
        recipient_id=recipient.id,
        detail=evidence,
        ip=ip,
        user_agent=ua,
        created_at=now,
    )

    db.flush()
    all_recipients = _recipients_for_request(db, req.id)
    for i, r in enumerate(all_recipients):
        if r.id == recipient.id:
            all_recipients[i] = recipient
    if all(r.status == CanarySignRecipientStatus.signed for r in all_recipients):
        complete_signing_request(db, req)
    else:
        req.updated_at = now
        db.add(req)
        db.commit()
        db.refresh(req)
    return req


def decline_signing(
    db: Session,
    req: CanarySignRequest,
    recipient: CanarySignRecipient,
    *,
    reason: str,
    ip: str | None = None,
    ua: str | None = None,
) -> CanarySignRequest:
    from app.portal_policy import authorize

    authorize(db, req.case_id, signing_request_id=req.id, lock=True)
    req = _lock_request(db, req)
    _refresh_recipient(db, req, recipient)
    mark_expired_if_needed(db, req)
    if req.status != CanarySignStatus.pending:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This signing request is no longer active",
        )
    if recipient.status == CanarySignRecipientStatus.signed:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Already signed"
        )

    now = utcnow()
    reason_text = (reason or "").strip()[:2000] or "Declined"
    recipient.status = CanarySignRecipientStatus.declined
    recipient.decline_reason = reason_text
    db.add(recipient)

    req.status = CanarySignStatus.declined
    req.status_detail = f"Declined by {recipient.name}: {reason_text}"[:500]
    req.updated_at = now
    db.add(req)

    _add_audit(
        db,
        req=req,
        event_type=CanarySignAuditEventType.declined,
        recipient_id=recipient.id,
        detail={"reason": reason_text},
        ip=ip,
        user_agent=ua,
    )
    log_portal_activity(
        db,
        case_id=req.case_id,
        contact_id=recipient.contact_id,
        action="canary_sign.declined",
        summary=f"Canary Sign declined: {req.subject}",
    )
    _notify_staff_declined(db, req, recipient, reason_text)
    log_event(
        db,
        actor_user_id=None,
        action="canary_sign.request.declined",
        entity_type="canary_sign_request",
        entity_id=str(req.id),
        meta={"case_id": str(req.case_id), "recipient_id": str(recipient.id)},
    )
    db.commit()
    db.refresh(req)
    return req


def _notify_staff_declined(
    db: Session, req: CanarySignRequest, recipient: CanarySignRecipient, reason: str
) -> None:
    for user in list_portal_staff_recipient_users(db, req.case_id, req.sent_by_user_id):
        deliver_staff_alert(
            db,
            user,
            kind=AlertKind.canary_sign_declined_staff,
            event_key=str(req.id),
            case_id=req.case_id,
            actor_id=req.sent_by_user_id,
            title="Portal",
            message=f"Canary Sign declined: {req.subject}.",
            context={
                "staff_name": user.display_name or user.email,
                "document_name": req.subject,
                "recipient_name": recipient.name,
                "decline_reason": reason,
            },
        )


def _completion_certificate(
    db: Session,
    req: CanarySignRequest,
    recipients: list[CanarySignRecipient],
    *,
    completed_at: datetime,
    signed_filename: str,
    signed_bytes: bytes,
) -> bytes:
    # This file is shared with every signer. Emails, raw IP addresses and browser
    # details remain in the staff-side records rather than being distributed.
    events: list[CertificateEvent] = []
    signed_details: dict[uuid.UUID, dict[str, Any]] = {}
    names = {recipient.id: recipient.name for recipient in recipients}
    for row in db.scalars(
        select(CanarySignAuditEvent).where(
            CanarySignAuditEvent.signing_request_id == req.id,
            CanarySignAuditEvent.event_type.in_((
                CanarySignAuditEventType.created,
                CanarySignAuditEventType.viewed,
                CanarySignAuditEventType.signed,
            )),
        ).order_by(CanarySignAuditEvent.created_at, CanarySignAuditEvent.id)
    ):
        if row.event_type == CanarySignAuditEventType.created:
            events.append(CertificateEvent(row.created_at, "Signing request created"))
        elif row.recipient_id in names:
            if row.event_type == CanarySignAuditEventType.viewed:
                events.append(CertificateEvent(row.created_at, f"First opened by {names[row.recipient_id]}"))
            elif row.event_type == CanarySignAuditEventType.signed:
                signed_details[row.recipient_id] = row.detail or {}

    for recipient_id, finished_at in db.execute(
        select(NotificationOutbox.signing_recipient_id, NotificationAttempt.finished_at)
        .join(NotificationAttempt, NotificationAttempt.notification_id == NotificationOutbox.id)
        .where(
            NotificationOutbox.signing_request_id == req.id,
            NotificationOutbox.kind == "canary_sign_requested",
            NotificationAttempt.state == "sent",
            NotificationAttempt.finished_at.is_not(None),
            NotificationAttempt.finished_at <= completed_at,
        )
    ):
        if recipient_id in names:
            events.append(CertificateEvent(finished_at, f"Invitation accepted by mail provider for {names[recipient_id]}"))

    signer_records = []
    for recipient in recipients:
        detail = signed_details.get(recipient.id, {})
        access_method = detail.get("access_method")
        signer_records.append(CertificateSigner(
            name=recipient.name,
            signed_at=recipient.signed_at,
            access_method=access_method if access_method in ("signing invitation", "client portal session") else None,
            consent_version=detail.get("consent_version"),
        ))
        if recipient.signed_at is not None:
            events.append(CertificateEvent(recipient.signed_at, f"Signed by {recipient.name}"))
    events.append(CertificateEvent(completed_at, "Signing request completed"))

    case = db.get(Case, req.case_id)
    return build_audit_certificate_pdf(
        subject=req.subject,
        matter_label=client_matter_description(case) if case else "",
        signers=signer_records,
        events=events,
        completed_at=completed_at,
        request_id=str(req.id),
        signed_filename=signed_filename,
        signed_sha256=hashlib.sha256(signed_bytes).hexdigest(),
        firm_name=firm_display_name(db.get(FirmSettings, 1)),
    )


def complete_signing_request(
    db: Session, req: CanarySignRequest, *, detail: str | None = None
) -> None:
    db.flush()
    req = db.execute(
        select(CanarySignRequest)
        .where(CanarySignRequest.id == req.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one()
    if req.status == CanarySignStatus.completed:
        return
    recipients = _recipients_for_request(db, req.id)
    if (
        req.status != CanarySignStatus.pending
        or not recipients
        or not all(r.status == CanarySignRecipientStatus.signed for r in recipients)
    ):
        raise HTTPException(
            status_code=409, detail="Signing request is not ready for completion"
        )
    if req.expires_at and _aware(req.expires_at) <= utcnow():
        raise HTTPException(status_code=409, detail="This signing request has expired")

    snapshot = (
        db.get(DbFile, req.snapshot_pdf_file_id) if req.snapshot_pdf_file_id else None
    )
    source = db.get(DbFile, req.source_file_id)
    if snapshot is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Signing snapshot missing",
        )

    ensure_files_root()
    abs_path = (FILES_ROOT / snapshot.storage_path).resolve()
    if not abs_path.is_file():
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Signing snapshot missing on disk",
        )
    pdf_bytes = _verified_pdf_bytes(snapshot, abs_path)

    # Apply fillable form answers and flatten before stamping Canary Sign overlays
    if getattr(req, "has_fillable_form", False) and req.form_responses:
        try:
            pdf_bytes = fill_and_flatten_acroform(pdf_bytes, req.form_responses)
        except Exception as e:
            log.exception("Canary Sign form fill/flatten failed for %s", req.id)
            raise http_exception_for_pdf_prepare_failure(e) from e

    fields = _fields_for_request(db, req.id)
    stamps = []
    for f in fields:
        if (
            not f.value
            or f.page is None
            or f.x_pct is None
            or f.y_pct is None
            or f.w_pct is None
            or f.h_pct is None
        ):
            continue
        stamp = stamp_from_field_value(
            page=int(f.page),
            x_pct=float(f.x_pct),
            y_pct=float(f.y_pct),
            w_pct=float(f.w_pct),
            h_pct=float(f.h_pct),
            field_type=f.field_type.value,
            value=f.value,
        )
        if stamp:
            stamps.append(stamp)

    try:
        signed_bytes = stamp_signed_pdf(pdf_bytes, stamps, require_all=True)
    except Exception as e:
        log.exception("Canary Sign stamp failed for %s", req.id)
        raise http_exception_for_pdf_prepare_failure(e) from e

    folder_path = (source.folder_path if source else "") or ""
    owner_id = req.sent_by_user_id or (source.owner_id if source else None)
    if owner_id is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="No owner for signed file",
        )

    stem = Path(source.original_filename if source else req.subject).stem or "document"
    signed_filename = f"{stem} (signed).pdf"
    now = utcnow()
    try:
        cert_bytes = _completion_certificate(
            db, req, recipients,
            completed_at=now,
            signed_filename=signed_filename,
            signed_bytes=signed_bytes,
        )
    except Exception as e:
        log.exception("Canary Sign certificate generation failed for %s", req.id)
        raise HTTPException(
            status_code=503,
            detail="Could not create the completion certificate. Please try again.",
        ) from e

    signed = _save_case_file(
        db,
        case_id=req.case_id,
        owner_id=owner_id,
        folder_path=folder_path,
        filename=signed_filename,
        mime_type="application/pdf",
        raw=signed_bytes,
        category=FileCategory.case_document,
        parent_file_id=source.id if source else None,
    )

    cert_file = _save_case_file(
        db,
        case_id=req.case_id,
        owner_id=owner_id,
        folder_path=folder_path,
        filename=f"{stem} (Canary Sign certificate).pdf",
        mime_type="application/pdf",
        raw=cert_bytes,
        category=FileCategory.case_document,
        parent_file_id=source.id if source else None,
    )

    req.status = CanarySignStatus.completed
    req.signed_file_id = signed.id
    req.certificate_file_id = cert_file.id
    req.completed_at = now
    req.updated_at = now
    req.status_detail = detail
    db.add(req)

    _add_audit(
        db,
        req=req,
        event_type=CanarySignAuditEventType.completed,
        detail={
            "signed_file_id": str(signed.id),
            "certificate_file_id": str(cert_file.id),
        },
        created_at=now,
    )

    # Case note for fee earner visibility
    if req.sent_by_user_id:
        names = ", ".join(r.name for r in recipients)
        db.add(
            CaseNote(
                id=uuid.uuid4(),
                case_id=req.case_id,
                author_user_id=req.sent_by_user_id,
                body=f"Canary Sign completed: {req.subject}\nSigned by: {names}\nFiled as: {signed.original_filename}",
                created_at=now,
                updated_at=now,
            )
        )

    log_portal_activity(
        db,
        case_id=req.case_id,
        action="canary_sign.completed",
        summary=f"Canary Sign completed: {req.subject}",
    )
    log_event(
        db,
        actor_user_id=req.sent_by_user_id,
        action="canary_sign.request.completed",
        entity_type="canary_sign_request",
        entity_id=str(req.id),
        meta={"case_id": str(req.case_id), "signed_file_id": str(signed.id)},
    )
    _notify_staff_completed(db, req)
    db.commit()


def _notify_staff_completed(db: Session, req: CanarySignRequest) -> None:
    for user in list_portal_staff_recipient_users(db, req.case_id, req.sent_by_user_id):
        deliver_staff_alert(
            db,
            user,
            kind=AlertKind.canary_sign_completed_staff,
            event_key=str(req.id),
            case_id=req.case_id,
            actor_id=req.sent_by_user_id,
            title="Portal",
            message=f"Canary Sign completed: {req.subject}.",
            context={
                "staff_name": user.display_name or user.email,
                "document_name": req.subject,
            },
        )


def _recipients_summary(recipients: list[CanarySignRecipient]) -> str:
    parts: list[str] = []
    for r in sorted(recipients, key=lambda x: (x.routing_order, x.created_at)):
        label = (r.name or "").strip() or r.email
        if r.email and label.lower() != r.email.lower():
            label = f"{label} ({r.email})"
        elif r.email:
            label = r.email
        if label:
            parts.append(label)
    return "; ".join(parts)


def list_signing_menu_rows(
    db: Session,
    *,
    user: User,
    status_filter: CanarySignStatus | None = None,
) -> list[dict[str, Any]]:
    q = (
        select(CanarySignRequest, Case)
        .join(Case, CanarySignRequest.case_id == Case.id)
        .order_by(CanarySignRequest.created_at.desc())
    )
    if status_filter is not None:
        q = q.where(CanarySignRequest.status == status_filter)
    rows = db.execute(q).all()
    if not rows:
        return []

    req_ids = [req.id for req, _ in rows]
    recipients = db.execute(
        select(CanarySignRecipient).where(CanarySignRecipient.signing_request_id.in_(req_ids))
    ).scalars().all()
    recip_by_req: dict[uuid.UUID, list[CanarySignRecipient]] = {}
    for r in recipients:
        recip_by_req.setdefault(r.signing_request_id, []).append(r)

    sender_ids = {req.sent_by_user_id for req, _ in rows if req.sent_by_user_id}
    sender_map: dict[uuid.UUID, str] = {}
    if sender_ids:
        for u in db.execute(select(User).where(User.id.in_(sender_ids))).scalars():
            sender_map[u.id] = u.display_name or u.email

    file_ids = {req.source_file_id for req, _ in rows if req.source_file_id}
    file_map: dict[uuid.UUID, str] = {}
    if file_ids:
        for f in db.execute(select(DbFile).where(DbFile.id.in_(file_ids))).scalars():
            file_map[f.id] = f.original_filename or ""

    out: list[dict[str, Any]] = []
    for req, case in rows:
        mark_expired_if_needed(db, req)
        if status_filter is not None and req.status != status_filter:
            continue
        if get_case_if_accessible(case.id, user, db) is None:
            continue
        recips = recip_by_req.get(req.id, [])
        out.append(
            {
                "id": req.id,
                "case_id": case.id,
                "case_number": case.case_number,
                "client_name": case.client_name,
                "matter_description": case.title or "",
                "subject": req.subject,
                "source_filename": file_map.get(req.source_file_id, "") if req.source_file_id else "",
                "status": req.status.value,
                "status_detail": req.status_detail,
                "order_mode": req.order_mode.value,
                "sent_by_user_id": req.sent_by_user_id,
                "sent_by_display_name": sender_map.get(req.sent_by_user_id) if req.sent_by_user_id else None,
                "recipients_summary": _recipients_summary(recips),
                "expires_at": req.expires_at,
                "created_at": req.created_at,
                "completed_at": req.completed_at,
                "voided_at": req.voided_at,
            }
        )
    return out


def list_case_requests(db: Session, case_id: uuid.UUID) -> list[CanarySignRequest]:
    rows = list(
        db.execute(
            select(CanarySignRequest)
            .where(CanarySignRequest.case_id == case_id)
            .order_by(CanarySignRequest.created_at.desc())
        )
        .scalars()
        .all()
    )
    for req in rows:
        mark_expired_if_needed(db, req)
    return rows


def _verified_pdf_bytes(row: DbFile, path: Path) -> bytes:
    raw = path.read_bytes()
    if not row.checksum:
        # Older signing artifacts predate checksum persistence. Preserve access,
        # but do not manufacture a verification baseline from untrusted bytes.
        log.warning("Canary Sign legacy file has no integrity baseline: file_id=%s", row.id)
        return raw
    if hashlib.sha256(raw).hexdigest() != row.checksum:
        log.error("Canary Sign file integrity failure: file_id=%s", row.id)
        raise HTTPException(
            status_code=409,
            detail="Document integrity check failed; contact staff to recover the file",
        )
    return raw


def _read_case_pdf_bytes(
    db: Session, file_id: uuid.UUID | None, *, missing: str
) -> tuple[bytes, str]:
    if not file_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=missing)
    row = db.get(DbFile, file_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=missing)
    ensure_files_root()
    abs_path = (FILES_ROOT / row.storage_path).resolve()
    if not abs_path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=missing)
    return _verified_pdf_bytes(row, abs_path), row.original_filename or "document.pdf"


def read_snapshot_pdf_bytes(db: Session, req: CanarySignRequest) -> bytes:
    raw, _name = _read_case_pdf_bytes(db, req.snapshot_pdf_file_id, missing="Snapshot PDF not available")
    return raw


def read_portal_preview_pdf(db: Session, req: CanarySignRequest) -> tuple[bytes, str]:
    """Prefer the signed PDF once complete; otherwise the signing snapshot."""
    if req.signed_file_id:
        try:
            return _read_case_pdf_bytes(
                db, req.signed_file_id, missing="Signed PDF not available"
            )
        except HTTPException as exc:
            if exc.status_code != 404:
                raise
    raw = read_snapshot_pdf_bytes(db, req)
    return raw, f"{(req.subject or 'document')[:80]}.pdf"


def read_signed_pdf_bytes(db: Session, req: CanarySignRequest) -> tuple[bytes, str]:
    return _read_case_pdf_bytes(db, req.signed_file_id, missing="Signed PDF not available yet")


def read_certificate_pdf_bytes(db: Session, req: CanarySignRequest) -> tuple[bytes, str]:
    return _read_case_pdf_bytes(db, req.certificate_file_id, missing="Certificate not available yet")
