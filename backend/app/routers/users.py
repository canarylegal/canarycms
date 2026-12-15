import os
import secrets
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

import mimetypes
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from pydantic import BaseModel, EmailStr
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.calendar_service import ensure_default_calendar
from app.case_time_service import user_has_charge_rate
from app.db import get_db
from app.deps import get_current_user
from app.email_crypt import decrypt_password, encrypt_password
from app.email_integration_settings import build_user_public
from app.file_storage import FILES_ROOT, ensure_files_root, user_signature_file_paths
from app.models import File as DbFile
from app.models import FileCategory, User
from app.signature_image import (
    MAX_SIGNATURE_BYTES,
    SignatureImageError,
    assert_signature_filename_and_mime,
    signature_storage_filename,
    validate_and_reencode_signature_image,
)
from app.matter_support import replace_user_team, team_member_ids
from app.permission_checks import (
    user_may_access_accounts_workspace,
    user_may_approve_invoice,
    user_may_approve_ledger,
    user_may_be_fee_earner,
    user_may_post_client,
    user_may_post_office,
    user_may_post_anticipated,
)
from app.radicale_htpasswd import remove_user, upsert_user
from app.models import StaffAppNotification
from app.schemas import (
    LedgerPermissionsOut,
    UserAppearanceUpdate,
    UserCalDAVProvisionOut,
    UserCalDAVRevealIn,
    UserCalDAVStatusOut,
    UserEmailHandlingUpdate,
    UserPublic,
    UserSignatureUpdate,
    UserUiPreferencesUpdate,
)
from app.schemas.auth import UserNotificationChannelUpdate
from app.security import verify_password
from app.user_appearance import normalize_appearance_update
from app.user_ui_preferences import UserUiPreferencesPatch, merge_ui_preferences_patch, user_ui_preferences_out


router = APIRouter(prefix="/users", tags=["users"])

DEFAULT_OUTLOOK_MAIL_URL = "https://outlook.office.com/mail"


def _validate_http_url(url: str) -> str:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="URL must use http:// or https://",
        )
    if not parsed.netloc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Invalid URL")
    return url


def _caldav_base_url() -> str:
    return (os.getenv("CANARY_CALDAV_PUBLIC_URL") or "http://localhost:5232").strip().rstrip("/")


def _caldav_principal_url(user_id: uuid.UUID) -> str:
    return f"{_caldav_base_url()}/{user_id}/"


def _caldav_username(user: User) -> str:
    return str(user.id)


class TeamMembersOut(BaseModel):
    user_ids: list[uuid.UUID]


class TeamMembersUpdate(BaseModel):
    user_ids: list[uuid.UUID] = []


class UserSummary(BaseModel):
    id: uuid.UUID
    email: EmailStr
    display_name: str
    initials: str
    role: str
    is_active: bool
    can_be_fee_earner: bool = False
    has_charge_rate: bool = False


@router.get("", response_model=list[UserSummary])
def list_users(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> list[UserSummary]:
    users = db.execute(select(User).order_by(User.display_name.asc())).scalars().all()
    return [
        UserSummary(
            id=u.id,
            email=u.email,
            display_name=u.display_name,
            initials=u.initials,
            role=u.role.value if hasattr(u.role, "value") else str(u.role),
            is_active=u.is_active,
            can_be_fee_earner=user_may_be_fee_earner(u, db),
            has_charge_rate=user_has_charge_rate(u),
        )
        for u in users
    ]


@router.get("/search", response_model=list[UserSummary])
def search_users(
    q: str = Query(min_length=1, max_length=100),
    limit: int = Query(default=20, ge=1, le=50),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[UserSummary]:
    needle = q.strip().lower()
    if not needle:
        return []
    pattern = f"%{needle}%"
    users = (
        db.execute(
            select(User)
            .where(
                User.is_active.is_(True),
                or_(
                    func.lower(User.display_name).like(pattern),
                    func.lower(User.email).like(pattern),
                    func.lower(User.initials).like(pattern),
                ),
            )
            .order_by(User.display_name.asc())
            .limit(limit)
        )
        .scalars()
        .all()
    )
    return [
        UserSummary(
            id=u.id,
            email=u.email,
            display_name=u.display_name,
            initials=u.initials,
            role=u.role.value if hasattr(u.role, "value") else str(u.role),
            is_active=u.is_active,
            can_be_fee_earner=user_may_be_fee_earner(u, db),
            has_charge_rate=user_has_charge_rate(u),
        )
        for u in users
    ]


@router.get("/me/ledger-permissions", response_model=LedgerPermissionsOut)
def my_ledger_permissions(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> LedgerPermissionsOut:
    return LedgerPermissionsOut(
        can_approve_ledger=user_may_approve_ledger(user, db),
        can_approve_invoices=user_may_approve_invoice(user, db),
        accounts_workspace_access=user_may_access_accounts_workspace(user, db),
        can_post_client=user_may_post_client(user, db),
        can_post_office=user_may_post_office(user, db),
        can_post_anticipated=user_may_post_anticipated(user, db),
    )


@router.get("/me/calendar", response_model=UserCalDAVStatusOut)
def get_my_calendar(user: User = Depends(get_current_user)) -> UserCalDAVStatusOut:
    enabled = bool(user.caldav_password_enc)
    return UserCalDAVStatusOut(
        enabled=enabled,
        caldav_url=_caldav_principal_url(user.id),
        caldav_username=_caldav_username(user),
    )


@router.post("/me/calendar/enable", response_model=UserCalDAVProvisionOut)
def enable_my_calendar(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> UserCalDAVProvisionOut:
    if user.caldav_password_enc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="CalDAV is already enabled. Use reset-password to rotate the app password, or disable first.",
        )
    plain = secrets.token_urlsafe(24)
    try:
        upsert_user(username=_caldav_username(user), plaintext_password=plain)
    except OSError as e:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Could not write CalDAV credentials: {e}",
        ) from e
    now = datetime.now(timezone.utc)
    user.caldav_password_enc = encrypt_password(plain)
    user.updated_at = now
    db.add(user)
    db.commit()
    ensure_default_calendar(db, user)
    return UserCalDAVProvisionOut(
        caldav_url=_caldav_principal_url(user.id),
        caldav_username=_caldav_username(user),
        caldav_password=plain,
    )


@router.post("/me/calendar/reset-password", response_model=UserCalDAVProvisionOut)
def reset_my_caldav_password(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserCalDAVProvisionOut:
    if not user.caldav_password_enc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="CalDAV is not enabled")
    plain = secrets.token_urlsafe(24)
    try:
        upsert_user(username=_caldav_username(user), plaintext_password=plain)
    except OSError as e:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Could not write CalDAV credentials: {e}",
        ) from e
    now = datetime.now(timezone.utc)
    user.caldav_password_enc = encrypt_password(plain)
    user.updated_at = now
    db.add(user)
    db.commit()
    return UserCalDAVProvisionOut(
        caldav_url=_caldav_principal_url(user.id),
        caldav_username=_caldav_username(user),
        caldav_password=plain,
    )


@router.post("/me/calendar/reveal-password", response_model=UserCalDAVProvisionOut)
def reveal_my_caldav_password(
    body: UserCalDAVRevealIn,
    user: User = Depends(get_current_user),
) -> UserCalDAVProvisionOut:
    """Return the stored CalDAV app password after confirming the Canary login password."""
    if not user.caldav_password_enc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="CalDAV is not enabled")
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Canary password is incorrect")
    try:
        plain = decrypt_password(user.caldav_password_enc)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not decrypt CalDAV password",
        ) from e
    if not plain:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored CalDAV password is empty - use Reset app password.",
        )
    return UserCalDAVProvisionOut(
        caldav_url=_caldav_principal_url(user.id),
        caldav_username=_caldav_username(user),
        caldav_password=plain,
        note=(
            "This is your current CalDAV app password. "
            "Use it in your calendar app (not your Canary login)."
        ),
    )


@router.delete("/me/calendar/disable", status_code=status.HTTP_204_NO_CONTENT)
def disable_my_calendar(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    if not user.caldav_password_enc:
        return None
    remove_user(_caldav_username(user))
    user.caldav_password_enc = None
    user.updated_at = datetime.now(timezone.utc)
    db.add(user)
    db.commit()
    return None


@router.put("/me/email-handling", response_model=UserPublic)
def put_my_email_handling(
    body: UserEmailHandlingUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserPublic:
    """Persist how matter e-mail compose opens (desktop mailto vs Outlook web)."""
    now = datetime.now(timezone.utc)
    user.email_launch_preference = body.email_launch_preference
    if body.email_launch_preference == "outlook_web":
        raw = (body.email_outlook_web_url or "").strip() or DEFAULT_OUTLOOK_MAIL_URL
        user.email_outlook_web_url = _validate_http_url(raw)
    else:
        user.email_outlook_web_url = None
        client = (body.email_desktop_client or user.email_desktop_client or "outlook").strip()
        if client not in ("outlook", "other"):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="email_desktop_client must be outlook or other.",
            )
        user.email_desktop_client = client
    user.updated_at = now
    db.add(user)
    db.commit()
    db.refresh(user)
    return build_user_public(user, db)


@router.put("/me/notification-channel", response_model=UserPublic)
def put_my_notification_channel(
    body: UserNotificationChannelUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserPublic:
    """Whether this person receives staff alerts by e-mail, in the app, or both."""
    user.notification_channel = body.notification_channel
    user.updated_at = datetime.now(timezone.utc)
    db.add(user)
    db.commit()
    db.refresh(user)
    return build_user_public(user, db)


class _AppNotificationIds(BaseModel):
    ids: list[uuid.UUID] | None = None


def _app_notification_out(row: StaffAppNotification) -> dict:
    return {
        "id": str(row.id),
        "title": row.title,
        "message": row.message,
        "created_at": row.created_at.isoformat() if row.created_at else "",
        "read": row.read_at is not None,
        "case_id": str(row.case_id) if row.case_id else None,
    }


@router.get("/me/app-notifications")
def list_my_app_notifications(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    rows = (
        db.execute(
            select(StaffAppNotification)
            .where(StaffAppNotification.user_id == user.id, StaffAppNotification.dismissed_at.is_(None))
            .order_by(StaffAppNotification.created_at.desc())
            .limit(50)
        )
        .scalars()
        .all()
    )
    return [_app_notification_out(row) for row in rows]


def _owned_app_notifications(db: Session, user: User, ids: list[uuid.UUID] | None) -> list[StaffAppNotification]:
    query = select(StaffAppNotification).where(StaffAppNotification.user_id == user.id)
    if ids is not None:
        if not ids:
            return []
        query = query.where(StaffAppNotification.id.in_(ids))
    return list(db.execute(query).scalars().all())


@router.post("/me/app-notifications/read")
def read_my_app_notifications(
    body: _AppNotificationIds,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    now = datetime.now(timezone.utc)
    for row in _owned_app_notifications(db, user, body.ids):
        if row.read_at is None:
            row.read_at = now
            db.add(row)
    db.commit()
    return {"ok": True}


@router.post("/me/app-notifications/dismiss")
def dismiss_my_app_notifications(
    body: _AppNotificationIds,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    now = datetime.now(timezone.utc)
    for row in _owned_app_notifications(db, user, body.ids):
        if row.dismissed_at is None:
            row.dismissed_at = now
            if row.read_at is None:
                row.read_at = now
            db.add(row)
    db.commit()
    return {"ok": True}


@router.put("/me/appearance", response_model=UserPublic)
def put_my_appearance(
    body: UserAppearanceUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserPublic:
    """Persist UI appearance preferences for this user account."""
    try:
        font, accent, mode, page_bg = normalize_appearance_update(
            font=body.font,
            accent=body.accent,
            mode=body.mode,
            page_bg=body.page_bg,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    user.appearance_font = font
    user.appearance_accent = accent
    user.appearance_mode = mode
    user.appearance_page_bg = page_bg
    user.updated_at = datetime.now(timezone.utc)
    db.add(user)
    db.commit()
    db.refresh(user)
    return build_user_public(user, db)


@router.put("/me/ui-preferences", response_model=UserPublic)
def put_my_ui_preferences(
    body: UserUiPreferencesUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserPublic:
    """Persist UI layout preferences for this user account (calendar view, task layout, sort order)."""
    patch = UserUiPreferencesPatch.model_validate(body.model_dump(exclude_unset=True))
    user.ui_preferences = merge_ui_preferences_patch(user.ui_preferences, patch)
    user.updated_at = datetime.now(timezone.utc)
    db.add(user)
    db.commit()
    db.refresh(user)
    return build_user_public(user, db)


@router.put("/me/signature-settings", response_model=UserPublic)
def put_my_signature_settings(
    body: UserSignatureUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserPublic:
    """Persist signature image scale (1–10; 7 = 2 inches wide in composed documents)."""
    user.signature_scale = body.signature_scale
    user.updated_at = datetime.now(timezone.utc)
    db.add(user)
    db.commit()
    db.refresh(user)
    return build_user_public(user, db)


_MAX_SIGNATURE_BYTES = MAX_SIGNATURE_BYTES


def _delete_user_signature_file(db: Session, user: User) -> None:
    from app.asset_lifecycle import retire_asset
    retire_asset(db, user, "signature_file_id", root=FILES_ROOT)


def _validate_signature_upload(filename: str, content_type: str | None) -> None:
    try:
        assert_signature_filename_and_mime(filename, content_type)
    except SignatureImageError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.post("/me/signature", response_model=UserPublic)
async def upload_my_signature(
    upload: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserPublic:
    from app.upload_scanning import scan_upload_async
    await scan_upload_async(upload)
    original = upload.filename or "signature.png"
    _validate_signature_upload(original, upload.content_type)
    ensure_files_root()

    raw = bytearray()
    while True:
        chunk = await upload.read(1024 * 64)
        if not chunk:
            break
        raw.extend(chunk)
        if len(raw) > _MAX_SIGNATURE_BYTES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Signature image must be 2 MB or smaller.",
            )
    try:
        png_bytes, mime = validate_and_reencode_signature_image(bytes(raw))
    except SignatureImageError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    stored_name = signature_storage_filename(original)
    file_id = uuid.uuid4()
    paths = user_signature_file_paths(user_id=user.id, file_id=file_id, original_filename=stored_name)
    from app.file_storage import write_bytes_atomic, stored_file_checksum
    write_bytes_atomic(paths.abs_path, png_bytes)
    size = len(png_bytes)

    row = DbFile(
        id=file_id,
        case_id=None,
        owner_id=user.id,
        category=FileCategory.user_signature,
        storage_path=paths.rel_path,
        folder_path="",
        is_pinned=False,
        original_filename=stored_name,
        mime_type=mime,
        size_bytes=size,
        version=1,
        checksum=stored_file_checksum(paths.abs_path),
        created_at=datetime.now(timezone.utc),
        updated_at=datetime.now(timezone.utc),
    )
    db.add(row)
    _delete_user_signature_file(db, user)
    # First uploads have no old asset to retire, so the new file may still be pending.
    db.flush()
    user.signature_file_id = file_id
    user.updated_at = datetime.now(timezone.utc)
    db.add(user)
    db.commit()
    db.refresh(user)
    return build_user_public(user, db)


def _require_team_owner(user: User, db: Session) -> None:
    if not user_may_be_fee_earner(user, db):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Fee earner permission is required to configure a team.",
        )


@router.get("/me/team", response_model=TeamMembersOut)
def get_my_team(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> TeamMembersOut:
    _require_team_owner(user, db)
    return TeamMembersOut(user_ids=team_member_ids(db, user.id))


@router.put("/me/team", response_model=TeamMembersOut)
def put_my_team(
    body: TeamMembersUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> TeamMembersOut:
    ids = replace_user_team(db, user, body.user_ids)
    db.commit()
    return TeamMembersOut(user_ids=ids)


@router.get("/{user_id}/team", response_model=TeamMembersOut)
def get_user_team(
    user_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> TeamMembersOut:
    del user
    owner = db.get(User, user_id)
    if owner is None or not owner.is_active:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    return TeamMembersOut(user_ids=team_member_ids(db, owner.id))


@router.delete("/me/signature", response_model=UserPublic)
def delete_my_signature(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> UserPublic:
    _delete_user_signature_file(db, user)
    user.updated_at = datetime.now(timezone.utc)
    db.add(user)
    db.commit()
    db.refresh(user)
    return build_user_public(user, db)
