"""Case-scoped client portal helpers (folder sharing, activity, staff notification settings)."""

from __future__ import annotations

import uuid
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.audit import log_event
from app.db import get_db
from app.deps import get_current_user, require_case_access
from app.file_storage import sanitize_folder_path
from app.models import Case, CaseContact, Contact, ContactPortalAccess, ContactPortalGrant, PortalActivityEvent, User
from app.portal_notifications import (
    ALERTS_NOT_CONFIGURED_MSG,
    notify_portal_contacts_files_added_batch,
    set_portal_staff_recipients,
)
from app.portal_case import active_portal_share_counts, require_case_portal_enabled
from app.portal_service import (
    contact_display_name,
    contact_has_portal_content_on_case,
    get_matter_portal_access,
    grant_is_client_visible,
    matter_portal_access_is_active,
    portal_access_is_active,
    require_shareable_portal_folder,
    resolve_matter_contact_email,
)
from app.matter_contact_constants import is_client_matter_contact_type, is_exchange_matter_contact_type
from app.schemas import (
    CasePortalActivityOut,
    CasePortalMenuSummaryOut,
    CasePortalFolderShareContactOut,
    CasePortalNotificationSettingsIn,
    CasePortalNotificationSettingsOut,
    CasePortalNotifyFilesIn,
    CasePortalNotifyFilesOut,
    CasePortalPreviewContactOut,
    CasePortalPreviewIn,
    CasePortalPreviewOut,
    CasePortalShareStatusOut,
    CasePortalStaffUserOut,
)
from app.security import create_portal_preview_exchange_token

router = APIRouter(prefix="/cases/{case_id}/portal", tags=["case-portal"])


def _require_portal(case_id: uuid.UUID, user: User, db: Session) -> None:
    require_case_access(case_id, user, db)
    require_case_portal_enabled(db, case_id)


def _staff_users_out(db: Session, user_ids: list[uuid.UUID]) -> list[CasePortalStaffUserOut]:
    if not user_ids:
        return []
    rows = db.execute(select(User).where(User.id.in_(user_ids))).scalars().all()
    by_id = {row.id: row for row in rows}
    out: list[CasePortalStaffUserOut] = []
    for uid in user_ids:
        row = by_id.get(uid)
        out.append(
            CasePortalStaffUserOut(
                id=uid,
                display_name=(row.display_name if row else "") or (row.email if row else "") or "Unknown user",
                email=(row.email if row else "") or "",
            )
        )
    return out


def _notification_settings_out(db: Session, user_ids: list[uuid.UUID]) -> CasePortalNotificationSettingsOut:
    ids = list(user_ids)
    return CasePortalNotificationSettingsOut(staff_user_ids=ids, staff_users=_staff_users_out(db, ids))


def _grant_for_exact_folder(
    db: Session,
    grants: list[ContactPortalGrant],
    *,
    contact_id: uuid.UUID,
    folder_path: str,
) -> ContactPortalGrant | None:
    folder = sanitize_folder_path(folder_path)
    for grant in grants:
        if grant.contact_id != contact_id:
            continue
        if not grant_is_client_visible(db, grant):
            continue
        if sanitize_folder_path(grant.folder_path) == folder:
            return grant
    return None


def _portal_access_by_contact_ids(
    db: Session,
    contact_ids: list[uuid.UUID],
) -> dict[uuid.UUID, ContactPortalAccess]:
    if not contact_ids:
        return {}
    rows = (
        db.execute(select(ContactPortalAccess).where(ContactPortalAccess.contact_id.in_(contact_ids)))
        .scalars()
        .all()
    )
    return {row.contact_id: row for row in rows}


def _preview_contacts_for_case(db: Session, case_id: uuid.UUID) -> list[CasePortalPreviewContactOut]:
    from app.canary_sign_service import list_pending_for_contact as list_pending_canary_sign
    from app.portal_form_service import list_pending_for_contact as list_pending_portal_forms
    from app.quote_portal_service import list_pending_quote_deliveries_for_contact

    case_contacts = (
        db.execute(select(CaseContact).where(CaseContact.case_id == case_id).order_by(CaseContact.name.asc()))
        .scalars()
        .all()
    )
    grants = db.execute(select(ContactPortalGrant).where(ContactPortalGrant.case_id == case_id)).scalars().all()
    contact_ids = [cc.contact_id for cc in case_contacts if cc.contact_id]
    access_by_contact = _portal_access_by_contact_ids(db, contact_ids)
    grant_counts: dict[uuid.UUID, int] = {}
    for grant in grants:
        if not grant_is_client_visible(db, grant):
            continue
        grant_counts[grant.contact_id] = grant_counts.get(grant.contact_id, 0) + 1

    out: list[CasePortalPreviewContactOut] = []
    seen: set[uuid.UUID] = set()
    for cc in case_contacts:
        if not cc.contact_id or cc.contact_id in seen:
            continue
        access = access_by_contact.get(cc.contact_id)
        if access is None or not portal_access_is_active(access):
            continue
        shared = grant_counts.get(cc.contact_id, 0)
        pending_quotes = sum(
            1
            for d in list_pending_quote_deliveries_for_contact(db, contact_id=cc.contact_id)
            if d.case_id == case_id
        )
        pending_forms = sum(
            1 for s in list_pending_portal_forms(db, cc.contact_id) if s.case_id == case_id
        )
        pending_signs = sum(
            1 for req, _recip in list_pending_canary_sign(db, cc.contact_id) if req.case_id == case_id
        )
        if shared <= 0 and pending_quotes <= 0 and pending_forms <= 0 and pending_signs <= 0:
            continue
        seen.add(cc.contact_id)
        out.append(
            CasePortalPreviewContactOut(
                contact_id=cc.contact_id,
                contact_name=(cc.name or "").strip() or "Contact",
                shared_folder_count=shared,
                pending_quote_count=pending_quotes,
                pending_form_count=pending_forms,
                pending_canary_sign_count=pending_signs,
            )
        )
    return out


def _validate_preview_contact(db: Session, case_id: uuid.UUID, contact_id: uuid.UUID) -> Contact:
    on_case = db.execute(
        select(CaseContact).where(CaseContact.case_id == case_id, CaseContact.contact_id == contact_id)
    ).scalar_one_or_none()
    if on_case is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contact is not on this matter")
    contact = db.get(Contact, contact_id)
    if contact is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Contact not found")
    access = db.execute(select(ContactPortalAccess).where(ContactPortalAccess.contact_id == contact_id)).scalar_one_or_none()
    if access is None or not portal_access_is_active(access):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Portal access is not active for this contact")
    if not contact_has_portal_content_on_case(db, contact_id=contact_id, case_id=case_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This contact has no portal content on this matter (share a folder, send a quote, or send a form)",
        )
    return contact


def _any_active_grant_on_case(
    db: Session,
    grants: list[ContactPortalGrant],
    *,
    contact_id: uuid.UUID,
) -> ContactPortalGrant | None:
    active = [g for g in grants if g.contact_id == contact_id and grant_is_client_visible(db, g)]
    if not active:
        return None
    downloadable = [g for g in active if g.can_download]
    return downloadable[0] if downloadable else active[0]


@router.get("/folder-share", response_model=list[CasePortalFolderShareContactOut])
def list_case_portal_folder_share_contacts(
    case_id: uuid.UUID,
    folder_path: str = Query(default=""),
    grant_scope: str = Query(default="folder"),
    require_portal_access: bool = Query(
        default=True,
        description="When false, include matter contacts without portal access (for quote/form/sign send).",
    ),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[CasePortalFolderShareContactOut]:
    _require_portal(case_id, user, db)
    matter_scope = grant_scope.strip().lower() == "matter"
    # Matter-scope listing (quotes/forms) does not need a folder path; folder share must be non-root.
    folder = "" if matter_scope else require_shareable_portal_folder(folder_path)
    case_contacts = (
        db.execute(select(CaseContact).where(CaseContact.case_id == case_id).order_by(CaseContact.name.asc()))
        .scalars()
        .all()
    )
    grants = db.execute(select(ContactPortalGrant).where(ContactPortalGrant.case_id == case_id)).scalars().all()
    contact_ids = [cc.contact_id for cc in case_contacts if cc.contact_id]
    access_by_contact = _portal_access_by_contact_ids(db, contact_ids)

    out: list[CasePortalFolderShareContactOut] = []
    seen: set[uuid.UUID] = set()
    for cc in case_contacts:
        if not cc.contact_id or cc.contact_id in seen:
            continue
        access = access_by_contact.get(cc.contact_id)
        access_active = access is not None and portal_access_is_active(access)
        exchange = is_exchange_matter_contact_type(cc.matter_contact_type)
        client = is_client_matter_contact_type(cc.matter_contact_type)
        matter_access = get_matter_portal_access(db, case_id=case_id, contact_id=cc.contact_id) if exchange else None
        matter_access_active = matter_access is not None and matter_portal_access_is_active(matter_access)

        if require_portal_access:
            # Folder share: clients need contact-wide login; exchange contacts listed for first-share provision.
            if client and not access_active:
                continue
            if not client and not exchange:
                continue
        # When require_portal_access=false (quote/form send), include all matter contacts as before.

        seen.add(cc.contact_id)
        if matter_scope:
            grant = _any_active_grant_on_case(db, grants, contact_id=cc.contact_id)
        else:
            grant = _grant_for_exact_folder(db, grants, contact_id=cc.contact_id, folder_path=folder)
        portal_ready = matter_access_active if exchange else access_active
        out.append(
            CasePortalFolderShareContactOut(
                case_contact_id=cc.id,
                contact_id=cc.contact_id,
                contact_name=(cc.name or "").strip() or "Contact",
                has_grant=grant is not None,
                grant_id=grant.id if grant else None,
                portal_access_active=portal_ready,
                email=resolve_matter_contact_email(db, case_id=case_id, contact_id=cc.contact_id),
                matter_contact_type=(cc.matter_contact_type or "").strip(),
                is_exchange_contact=exchange,
            )
        )
    return out


@router.get("/menu-summary", response_model=CasePortalMenuSummaryOut)
def case_portal_menu_summary(
    case_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CasePortalMenuSummaryOut:
    """Outstanding and completed portal work for the case menu preview."""
    _require_portal(case_id, user, db)
    from app.models import (
        CanarySignRequest,
        CanarySignStatus,
        PortalFormSubmission,
        PortalFormSubmissionStatus,
        QuotePortalDelivery,
        QuotePortalDeliveryStatus,
    )

    def _count(model, *criteria) -> int:
        return int(db.scalar(select(func.count()).select_from(model).where(*criteria)) or 0)

    outstanding = (
        _count(
            PortalFormSubmission,
            PortalFormSubmission.case_id == case_id,
            PortalFormSubmission.status == PortalFormSubmissionStatus.pending,
        )
        + _count(
            QuotePortalDelivery,
            QuotePortalDelivery.case_id == case_id,
            QuotePortalDelivery.status == QuotePortalDeliveryStatus.pending,
        )
        + _count(
            CanarySignRequest,
            CanarySignRequest.case_id == case_id,
            CanarySignRequest.status == CanarySignStatus.pending,
        )
    )
    completed = (
        _count(
            PortalFormSubmission,
            PortalFormSubmission.case_id == case_id,
            PortalFormSubmission.status == PortalFormSubmissionStatus.completed,
        )
        + _count(
            QuotePortalDelivery,
            QuotePortalDelivery.case_id == case_id,
            QuotePortalDelivery.status.in_((QuotePortalDeliveryStatus.accepted, QuotePortalDeliveryStatus.declined)),
        )
        + _count(
            CanarySignRequest,
            CanarySignRequest.case_id == case_id,
            CanarySignRequest.status.in_((CanarySignStatus.completed, CanarySignStatus.declined)),
        )
    )
    return CasePortalMenuSummaryOut(outstanding=outstanding, completed=completed)


@router.get("/share-status", response_model=CasePortalShareStatusOut)
def case_portal_share_status(
    case_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CasePortalShareStatusOut:
    case = require_case_access(case_id, user, db)
    grant_count, contact_count = active_portal_share_counts(db, case_id)
    return CasePortalShareStatusOut(
        portal_enabled=bool(case.portal_enabled),
        active_grant_count=grant_count,
        contact_count=contact_count,
    )


@router.get("/activity", response_model=list[CasePortalActivityOut])
def list_case_portal_activity(
    case_id: uuid.UUID,
    limit: int = Query(default=50, ge=1, le=200),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[CasePortalActivityOut]:
    _require_portal(case_id, user, db)
    rows = (
        db.execute(
            select(PortalActivityEvent)
            .where(PortalActivityEvent.case_id == case_id)
            .order_by(PortalActivityEvent.created_at.desc())
            .limit(limit)
        )
        .scalars()
        .all()
    )
    out: list[CasePortalActivityOut] = []
    for row in rows:
        cname = None
        if row.contact_id:
            c = db.get(Contact, row.contact_id)
            cname = contact_display_name(c) if c else None
        out.append(
            CasePortalActivityOut(
                id=row.id,
                action=row.action,
                summary=row.summary,
                contact_name=cname,
                created_at=row.created_at,
            )
        )
    return out


@router.get("/notification-settings", response_model=CasePortalNotificationSettingsOut)
def get_case_portal_notification_settings(
    case_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CasePortalNotificationSettingsOut:
    _require_portal(case_id, user, db)
    from app.models import CasePortalStaffRecipient

    ids = (
        db.execute(select(CasePortalStaffRecipient.user_id).where(CasePortalStaffRecipient.case_id == case_id))
        .scalars()
        .all()
    )
    return _notification_settings_out(db, ids)


@router.put("/notification-settings", response_model=CasePortalNotificationSettingsOut)
def update_case_portal_notification_settings(
    case_id: uuid.UUID,
    payload: CasePortalNotificationSettingsIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CasePortalNotificationSettingsOut:
    _require_portal(case_id, user, db)
    kept = set_portal_staff_recipients(db, case_id, payload.staff_user_ids)
    db.commit()
    return _notification_settings_out(db, kept)


@router.get("/preview-contacts", response_model=list[CasePortalPreviewContactOut])
def list_case_portal_preview_contacts(
    case_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[CasePortalPreviewContactOut]:
    _require_portal(case_id, user, db)
    return _preview_contacts_for_case(db, case_id)


@router.post("/preview", response_model=CasePortalPreviewOut)
def create_case_portal_preview(
    case_id: uuid.UUID,
    payload: CasePortalPreviewIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CasePortalPreviewOut:
    _require_portal(case_id, user, db)
    contact = _validate_preview_contact(db, case_id, payload.contact_id)
    exchange_token = create_portal_preview_exchange_token(
        contact_id=str(contact.id),
        case_id=str(case_id),
        staff_user_id=str(user.id),
        staff_version=user.auth_token_version,
    )
    log_event(
        db,
        actor_user_id=user.id,
        action="portal.preview.issue",
        entity_type="contact",
        entity_id=str(contact.id),
        meta={"case_id": str(case_id), "contact_id": str(contact.id)},
    )
    db.commit()
    cname = contact_display_name(contact)
    preview_path = f"/portal?staff_preview=1&preview_exchange={quote(exchange_token, safe='')}"
    return CasePortalPreviewOut(
        exchange_token=exchange_token,
        contact_name=cname,
        preview_url=preview_path,
    )


@router.post("/notify-files-added", response_model=CasePortalNotifyFilesOut)
def case_portal_notify_files_added(
    case_id: uuid.UUID,
    payload: CasePortalNotifyFilesIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> CasePortalNotifyFilesOut:
    _require_portal(case_id, user, db)
    result = notify_portal_contacts_files_added_batch(
        db,
        case_id=case_id,
        folder_path=payload.folder_path,
        filenames=payload.filenames,
        actor_user_id=user.id,
    )
    db.commit()
    return CasePortalNotifyFilesOut(
        contacts_notified=result.contacts_notified,
        alerts_skipped_reason=result.alerts_skipped_reason,
    )
