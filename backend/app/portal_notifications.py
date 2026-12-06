"""Portal notification routing: client prefs, staff recipients, batch file alerts."""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.alert_dispatch import AlertKind, dispatch_alert, firm_alerts_configured, matter_deep_link
from app.notification_outbox import enqueue_staff
from app.case_reference import display_case_number
from app.models import Case, CasePortalStaffRecipient, Contact, ContactPortalAccess, ContactPortalGrant, User
from app.portal_service import contact_display_name, default_grant_label, file_folder_in_grant, grant_is_active, utcnow
from app.schemas.portal import ContactPortalNotificationPrefsIn, ContactPortalNotificationPrefsOut

ALERTS_NOT_CONFIGURED_MSG = (
    "Automated e-mail is not configured. Ask an administrator to enable Admin → E-mail → "
    "“Enable automated alert e-mail” and set up Graph or SMTP."
)


def staff_matter_label(case: Case | None) -> str:
    """Matter label for staff alerts (reference + title when available)."""
    if case is None:
        return "matter"
    ref = display_case_number(case.case_number, case.status)
    title = (case.title or "").strip()
    if ref and title and title != ref:
        return f"{ref} - {title}"
    return ref or title or "matter"


def staff_matter_context(db: Session, case_id: uuid.UUID) -> dict[str, str]:
    case = db.get(Case, case_id)
    return {
        "matter_label": staff_matter_label(case),
        "matter_url": matter_deep_link(case_id),
    }


@dataclass(frozen=True)
class PortalNotifyResult:
    contacts_notified: int
    staff_notified: int
    alerts_skipped_reason: str | None = None


def contact_notification_access(db: Session, contact_id: uuid.UUID) -> ContactPortalAccess | None:
    return db.execute(select(ContactPortalAccess).where(ContactPortalAccess.contact_id == contact_id)).scalar_one_or_none()


def notification_prefs_out(row: ContactPortalAccess) -> ContactPortalNotificationPrefsOut:
    return ContactPortalNotificationPrefsOut(
        notify_files_added=bool(row.notify_files_added),
        notify_folder_shared=bool(row.notify_folder_shared),
    )


def apply_contact_notification_prefs(
    db: Session,
    row: ContactPortalAccess,
    payload: ContactPortalNotificationPrefsIn,
) -> ContactPortalNotificationPrefsOut:
    for key, value in payload.model_dump(exclude_unset=True).items():
        if value is not None:
            setattr(row, key, value)
    row.updated_at = utcnow()
    db.add(row)
    db.commit()
    return notification_prefs_out(row)


def contact_wants_notification(db: Session, contact_id: uuid.UUID, kind: AlertKind) -> bool:
    row = db.execute(select(ContactPortalAccess).where(ContactPortalAccess.contact_id == contact_id)).scalar_one_or_none()
    if row is None or not row.enabled:
        return False
    if kind == AlertKind.portal_contact_files_added:
        return bool(row.notify_files_added)
    if kind == AlertKind.portal_contact_folder:
        return bool(row.notify_folder_shared)
    if kind in (AlertKind.portal_contact_access, AlertKind.portal_login_otp):
        return True
    return True


def _table_ready(db: Session, name: str) -> bool:
    """Look at this session's connection. A second connection to sqlite :memory: is a different database."""
    from sqlalchemy import inspect

    return inspect(db.connection()).has_table(name)


def _legacy_portal_staff(db: Session, case: Case) -> list[User]:
    rows = (
        db.execute(select(CasePortalStaffRecipient.user_id).where(CasePortalStaffRecipient.case_id == case.id))
        .scalars()
        .all()
    )
    if rows:
        users = db.execute(select(User).where(User.id.in_(rows), User.is_active.is_(True))).scalars().all()
        return list(users)
    fee = db.get(User, case.fee_earner_user_id)
    if fee and fee.is_active and (fee.email or "").strip():
        return [fee]
    return []


# Until a fee earner saves a choice: fee earner on, except Calendar, where the
# person who turned the reminder on stays included and the fee earner does not
# start receiving every opted-in event.
MENU_AUDIENCE_DEFAULTS: dict[str, tuple[bool, bool, bool]] = {
    "portal": (True, False, False),
    "calendar": (False, False, True),
    "anticipated_payments": (True, False, True),
    "invoices": (True, False, True),
}


def menu_audience_flags(db: Session, case_id: uuid.UUID, menu_key: str) -> tuple[bool, bool, bool] | None:
    """Role flags for one case menu. None means the audience table is not present yet."""
    if not _table_ready(db, "case_notification_audience"):
        return None
    from app.models import CaseNotificationAudience

    row = db.get(CaseNotificationAudience, (case_id, menu_key))
    if row is None:
        return MENU_AUDIENCE_DEFAULTS.get(menu_key, (True, False, False))
    return bool(row.notify_fee_earner), bool(row.notify_support), bool(row.notify_process_owner)


def portal_audience_flags(db: Session, case_id: uuid.UUID) -> tuple[bool, bool, bool] | None:
    """Role flags for the Portal menu. None means the audience table is not present yet."""
    return menu_audience_flags(db, case_id, "portal")


def list_portal_staff_recipient_users(
    db: Session, case_id: uuid.UUID, process_owner_id: uuid.UUID | None = None
) -> list[User]:
    """Staff who should hear about Portal on this file.

    The fee earner chooses fee earner, every support member, and the person who
    started the process. Until that choice is stored, the previous named list
    (or the fee earner) is used.
    """
    case = db.get(Case, case_id)
    if case is None:
        return []
    users = list_menu_recipient_users(db, case_id, "portal", process_owner_id)
    if users is None:
        return _legacy_portal_staff(db, case)
    return users


def list_menu_recipient_users(
    db: Session,
    case_id: uuid.UUID,
    menu_key: str,
    process_owner_id: uuid.UUID | None = None,
) -> list[User] | None:
    """Staff chosen for one case menu.

    None means the audience table is not present yet, so the caller keeps its
    previous recipient. An empty list means the fee earner has turned everyone off.
    """
    case = db.get(Case, case_id)
    if case is None:
        return []
    flags = menu_audience_flags(db, case_id, menu_key)
    if flags is None:
        return None
    notify_fee, notify_support, notify_owner = flags
    ordered: list[uuid.UUID] = []
    if notify_fee and case.fee_earner_user_id:
        ordered.append(case.fee_earner_user_id)
    if notify_support:
        from app.models import CaseSupportMember

        support_ids = (
            db.execute(
                select(CaseSupportMember.user_id)
                .where(CaseSupportMember.case_id == case_id)
                .order_by(CaseSupportMember.position, CaseSupportMember.user_id)
            )
            .scalars()
            .all()
        )
        ordered.extend(support_ids)
    if notify_owner and process_owner_id:
        ordered.append(process_owner_id)
    seen: set[uuid.UUID] = set()
    users: list[User] = []
    for uid in ordered:
        if uid in seen:
            continue
        seen.add(uid)
        user = db.get(User, uid)
        if user is not None and user.is_active:
            users.append(user)
    return users


def user_notification_channel(user: User) -> str:
    channel = getattr(user, "notification_channel", None) or "both"
    if channel not in ("email", "in_app", "both"):
        return "both"
    return channel


def deliver_staff_alert(
    db: Session,
    user: User,
    *,
    kind: AlertKind | str,
    case_id: uuid.UUID | None,
    event_key: str,
    context: dict,
    actor_id: uuid.UUID | None,
    title: str,
    message: str,
) -> bool:
    """Send one staff alert on the channels that person has chosen."""
    channel = user_notification_channel(user)
    delivered = False
    if channel in ("email", "both") and (user.email or "").strip():
        if enqueue_staff(
            db,
            kind=kind,
            case_id=case_id,
            event_key=event_key,
            recipient_user_id=user.id,
            actor_id=actor_id,
            context=context,
        ):
            delivered = True
    if channel in ("in_app", "both") and message.strip() and _table_ready(db, "staff_app_notification"):
        from app.models import StaffAppNotification

        kind_value = getattr(kind, "value", kind)
        identity = uuid.uuid5(
            uuid.NAMESPACE_URL,
            f"canary:app:{case_id}:{kind_value}:{event_key}:{user.id}",
        )
        if db.get(StaffAppNotification, identity) is None:
            db.add(
                StaffAppNotification(
                    id=identity,
                    user_id=user.id,
                    case_id=case_id,
                    kind=str(kind_value),
                    title=(title or "Portal").strip()[:200] or "Portal",
                    message=message.strip(),
                )
            )
            db.flush()
        delivered = True
    return delivered


def set_portal_staff_recipients(db: Session, case_id: uuid.UUID, user_ids: list[uuid.UUID]) -> list[uuid.UUID]:
    existing = (
        db.execute(select(CasePortalStaffRecipient).where(CasePortalStaffRecipient.case_id == case_id)).scalars().all()
    )
    for row in existing:
        db.delete(row)
    kept: list[uuid.UUID] = []
    for uid in user_ids:
        u = db.get(User, uid)
        if u is None or not u.is_active:
            continue
        db.add(CasePortalStaffRecipient(case_id=case_id, user_id=uid))
        kept.append(uid)
    db.flush()
    return kept


def notify_portal_contacts_files_added_batch(
    db: Session,
    *,
    case_id: uuid.UUID,
    folder_path: str,
    filenames: list[str],
    actor_user_id: uuid.UUID | None = None,
) -> PortalNotifyResult:
    """One e-mail per contact listing all new filenames."""
    names = [f.strip() for f in filenames if f and f.strip()]
    if not names:
        return PortalNotifyResult(0, 0, None)
    from app.portal_case import case_portal_enabled

    if not case_portal_enabled(db, case_id):
        return PortalNotifyResult(0, 0, None)
    if not firm_alerts_configured(db):
        return PortalNotifyResult(0, 0, ALERTS_NOT_CONFIGURED_MSG)

    from app.alert_dispatch import portal_public_url as _portal_url

    grants = db.execute(select(ContactPortalGrant).where(ContactPortalGrant.case_id == case_id)).scalars().all()
    portal_url = _portal_url()
    sent = 0
    seen: set[uuid.UUID] = set()
    area_label = None
    for grant in grants:
        if not grant_is_active(grant):
            continue
        if not file_folder_in_grant(file_folder=folder_path, grant_folder=grant.folder_path):
            continue
        if grant.contact_id in seen:
            continue
        if not contact_wants_notification(db, grant.contact_id, AlertKind.portal_contact_files_added):
            seen.add(grant.contact_id)
            continue
        contact = db.get(Contact, grant.contact_id)
        if not contact or not (contact.email or "").strip():
            seen.add(grant.contact_id)
            continue
        seen.add(grant.contact_id)
        area = default_grant_label(db, grant)
        if area_label is None:
            area_label = area
        if dispatch_alert(
            db,
            AlertKind.portal_contact_files_added,
            to_email=contact.email,
            context={
                "contact_name": contact_display_name(contact),
                "area_label": area,
                "filenames": names,
                "portal_url": portal_url,
            },
            actor_user_id=actor_user_id,
        ):
            sent += 1
    return PortalNotifyResult(sent, 0, None)


def notify_portal_staff_client_upload(
    db: Session,
    *,
    case_id: uuid.UUID,
    contact: Contact,
    grant: ContactPortalGrant,
    filename: str,
    file_id: uuid.UUID,
) -> PortalNotifyResult:
    area = default_grant_label(db, grant)
    matter_ctx = staff_matter_context(db, case_id)
    staff_sent = 0
    contact_name = contact_display_name(contact)
    owner_id = getattr(grant, "created_by_user_id", None)
    for user in list_portal_staff_recipient_users(db, case_id, owner_id):
        if deliver_staff_alert(
            db,
            user,
            kind=AlertKind.portal_staff_upload,
            case_id=case_id,
            event_key=str(file_id),
            actor_id=None,
            title="Portal",
            message=f"{contact_name} uploaded {filename}.",
            context={
                "contact_name": contact_name,
                "area_label": area,
                "filename": filename,
                **matter_ctx,
            },
        ):
            staff_sent += 1
    return PortalNotifyResult(0, staff_sent, None)


def notify_portal_staff_form_completed(
    db: Session,
    *,
    case_id: uuid.UUID,
    contact: Contact,
    form_name: str,
    matter_label: str,
    submission_id: uuid.UUID,
    process_owner_id: uuid.UUID | None = None,
) -> PortalNotifyResult:
    matter_ctx = staff_matter_context(db, case_id)
    # Prefer staff reference label; fall back to caller-provided client-facing label.
    if not matter_ctx["matter_label"] or matter_ctx["matter_label"] == "matter":
        matter_ctx["matter_label"] = (matter_label or "").strip() or "matter"
    staff_sent = 0
    contact_name = contact_display_name(contact)
    for user in list_portal_staff_recipient_users(db, case_id, process_owner_id):
        if deliver_staff_alert(
            db,
            user,
            kind=AlertKind.portal_form_completed,
            case_id=case_id,
            event_key=str(submission_id),
            actor_id=None,
            title="Portal",
            message=f"{contact_name} completed {form_name}.",
            context={
                "contact_name": contact_name,
                "form_name": form_name,
                **matter_ctx,
            },
        ):
            staff_sent += 1
    return PortalNotifyResult(0, staff_sent, None)
