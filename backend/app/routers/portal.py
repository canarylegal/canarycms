"""Public client portal (access code login, scoped folder browse/upload)."""

from __future__ import annotations

import mimetypes
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, File as FastAPIFile, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import (
    get_portal_contact,
    get_portal_session,
    get_portal_write_contact,
    require_portal_client_audience,
    require_portal_client_write,
)
from app.file_storage import FILES_ROOT, path_is_under_files_root
from app.models import (
    Contact,
    DocusignSigningRequest,
    File,
    FileCategory,
    FirmSettings,
    PortalFormSubmissionStatus,
)
from app.portal_branding import (
    firm_display_name,
    portal_title,
)
from app.portal_auth_service import (
    portal_auth as portal_auth_service,
    portal_canary_sign_exchange as portal_canary_sign_exchange_service,
    portal_confirm_code_reset as portal_confirm_code_reset_service,
    portal_form_exchange as portal_form_exchange_service,
    portal_preview_exchange as portal_preview_exchange_service,
    portal_quote_exchange as portal_quote_exchange_service,
    portal_request_code_reset as portal_request_code_reset_service,
)
from app.portal_browse_service import (
    browse_grant as browse_grant_service,
    canary_request_for_contact,
    canary_sign_certificate_pdf as canary_sign_certificate_pdf_service,
    canary_sign_pdf as canary_sign_pdf_service,
    canary_sign_signed_pdf as canary_sign_signed_pdf_service,
    client_actions as client_actions_service,
    download_file as download_file_service,
    download_grant_zip as download_grant_zip_service,
    download_quote_delivery_file as download_quote_delivery_file_service,
    file_out as _file_out,  # noqa: F401 - re-export
    form_pending_out as _form_pending_out,  # noqa: F401 - re-export
    grant_summaries as _grant_summaries,  # noqa: F401 - re-export
    issue_file_open_token as issue_file_open_token_service,
    list_files as list_files_service,
    list_forms as list_forms_service,
    open_file_with_token as open_file_with_token_service,
    pending_forms_for_grant as _pending_forms_for_grant,  # noqa: F401 - re-export
    portal_session as portal_session_service,
    quote_delivery_view as _quote_delivery_view,
    safe_zip_name as _safe_zip_name,  # noqa: F401 - re-export
    unlink_if_exists as _unlink_if_exists,  # noqa: F401 - re-export
    upload_file as upload_file_service,
)
from app.quote_portal_service import (
    get_delivery_for_contact,
    list_pending_quote_deliveries_for_contact,
    respond_to_quote_delivery,
)
from app.commercial_hooks import (
    create_signing_redirect_url,
    docusign_portal_signing_view,
    get_recipient_by_sign_token,
    list_pending_docusign_for_contact,
    sync_envelope_status,
)
from app.canary_sign_service import (
    claim_form_lock as canary_claim_form_lock,
    decline_signing as canary_decline_signing,
    list_for_contact as list_canary_sign_for_contact,
    portal_signing_view as canary_portal_signing_view,
    record_view as canary_record_view,
    save_form_responses as canary_save_form_responses,
    submit_signature as canary_submit_signature,
)
from app.portal_form_service import (
    complete_submission,
    get_submission_for_contact,
    portal_form_detail,
    upload_submission_file,
)
from app.portal_notifications import apply_contact_notification_prefs, contact_notification_access, notification_prefs_out
from app.portal_service import get_grant_for_contact
from app.schemas import (
    PortalAuthIn,
    PortalAuthOut,
    PortalBrowseOut,
    PortalCanarySignDeclineIn,
    PortalCanarySignExchangeIn,
    PortalCanarySignExchangeOut,
    PortalCanarySignFormResponsesIn,
    PortalCanarySignOut,
    PortalCanarySignSubmitIn,
    PortalClientActionsOut,
    PortalConfigOut,
    PortalFileOut,
    PortalCodeResetConfirmIn,
    PortalCodeResetConfirmOut,
    ContactPortalNotificationPrefsIn,
    ContactPortalNotificationPrefsOut,
    PortalCodeResetRequestIn,
    PortalPreviewExchangeIn,
    PortalQuoteDeliveryViewOut,
    PortalQuoteExchangeIn,
    PortalQuoteExchangeOut,
    PortalQuoteRespondIn,
    PortalSessionOut,
    PortalDocusignSigningOut,
    PortalFormDetailOut,
    PortalFormExchangeIn,
    PortalFormExchangeOut,
    PortalFormPendingOut,
    PortalFormSubmitIn,
    PortalFormSubmissionOut,
)
from app.client_ip import client_ip_from_request
from app.security import PortalSessionPayload

# Alias for canary helper re-export (tests / callers may use underscore name).
_canary_request_for_contact = canary_request_for_contact  # noqa: F401

router = APIRouter(prefix="/portal", tags=["portal"])


@router.get("/config", response_model=PortalConfigOut)
def portal_config(db: Session = Depends(get_db)) -> PortalConfigOut:
    from app.portal_background import portal_background_color, portal_font_color

    firm = db.get(FirmSettings, 1)
    name = firm_display_name(firm)
    logo_enabled = bool(firm.portal_logo_enabled) if firm else True
    logo_url = (
        "/portal/logo" if firm and firm.portal_logo_file_id and logo_enabled else None
    )
    bg_url = "/portal/background" if firm and firm.portal_background_file_id else None
    return PortalConfigOut(
        firm_name=name,
        portal_title=portal_title(firm),
        portal_logo_url=logo_url,
        portal_logo_enabled=logo_enabled,
        portal_background_color=portal_background_color(firm),
        portal_background_url=bg_url,
        portal_font_color=portal_font_color(firm),
        portal_background_on_signed_in=bool(firm.portal_background_on_signed_in) if firm else True,
    )


@router.get("/logo")
def portal_logo(db: Session = Depends(get_db)) -> FileResponse:
    firm = db.get(FirmSettings, 1)
    if firm is None or not firm.portal_logo_file_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Portal logo not configured")
    frow = db.get(File, firm.portal_logo_file_id)
    if frow is None or frow.category != FileCategory.firm_portal_logo:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Portal logo not configured")
    abs_path = (FILES_ROOT / frow.storage_path).resolve()
    if not abs_path.is_file() or not path_is_under_files_root(abs_path):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Portal logo not found")
    media = (frow.mime_type or mimetypes.guess_type(frow.original_filename)[0] or "image/png").split(";", 1)[0]
    return FileResponse(abs_path, media_type=media, filename=frow.original_filename)


@router.get("/background")
def portal_background(db: Session = Depends(get_db)) -> FileResponse:
    firm = db.get(FirmSettings, 1)
    if firm is None or not firm.portal_background_file_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Portal background not configured")
    frow = db.get(File, firm.portal_background_file_id)
    if frow is None or frow.category != FileCategory.firm_portal_background:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Portal background not configured")
    abs_path = (FILES_ROOT / frow.storage_path).resolve()
    if not abs_path.is_file() or not path_is_under_files_root(abs_path):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Portal background not found")
    media = (frow.mime_type or mimetypes.guess_type(frow.original_filename)[0] or "image/jpeg").split(";", 1)[0]
    return FileResponse(abs_path, media_type=media, filename=frow.original_filename)


@router.post("/auth", response_model=PortalAuthOut)
def portal_auth(payload: PortalAuthIn, request: Request, db: Session = Depends(get_db)) -> PortalAuthOut:
    return portal_auth_service(payload, request, db)


@router.post("/auth/request-code-reset", status_code=status.HTTP_204_NO_CONTENT)
def portal_request_code_reset(
    payload: PortalCodeResetRequestIn, request: Request, db: Session = Depends(get_db)
) -> None:
    return portal_request_code_reset_service(payload, request, db)


@router.post("/auth/confirm-code-reset", response_model=PortalCodeResetConfirmOut)
def portal_confirm_code_reset(
    payload: PortalCodeResetConfirmIn, request: Request, db: Session = Depends(get_db)
) -> PortalCodeResetConfirmOut:
    return portal_confirm_code_reset_service(payload, request, db)


@router.post("/auth/preview-exchange", response_model=PortalAuthOut)
def portal_preview_exchange(payload: PortalPreviewExchangeIn, db: Session = Depends(get_db)) -> PortalAuthOut:
    return portal_preview_exchange_service(payload, db)


@router.post("/quote-exchange", response_model=PortalQuoteExchangeOut)
def portal_quote_exchange(payload: PortalQuoteExchangeIn, db: Session = Depends(get_db)) -> PortalQuoteExchangeOut:
    return portal_quote_exchange_service(payload, db)


@router.post("/form-exchange", response_model=PortalFormExchangeOut)
def portal_form_exchange(payload: PortalFormExchangeIn, db: Session = Depends(get_db)) -> PortalFormExchangeOut:
    return portal_form_exchange_service(payload, db)


@router.get("/quote-deliveries", response_model=list[PortalQuoteDeliveryViewOut])
def portal_list_quote_deliveries(
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> list[PortalQuoteDeliveryViewOut]:
    require_portal_client_audience(session)
    from app.portal_policy import visible

    rows = [
        d
        for d in list_pending_quote_deliveries_for_contact(db, contact_id=contact.id)
        if visible(db, d.case_id, resource_kind="quote", resource_id=d.id)
    ]
    return [_quote_delivery_view(db, d) for d in rows]


@router.get("/quote-deliveries/{delivery_id}", response_model=PortalQuoteDeliveryViewOut)
def portal_get_quote_delivery(
    delivery_id: uuid.UUID,
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
) -> PortalQuoteDeliveryViewOut:
    delivery = get_delivery_for_contact(db, delivery_id, contact.id)
    return _quote_delivery_view(db, delivery)


@router.post("/quote-deliveries/{delivery_id}/respond", response_model=PortalQuoteDeliveryViewOut)
def portal_respond_quote_delivery(
    delivery_id: uuid.UUID,
    payload: PortalQuoteRespondIn,
    contact: Contact = Depends(get_portal_write_contact),
    db: Session = Depends(get_db),
) -> PortalQuoteDeliveryViewOut:
    delivery = get_delivery_for_contact(db, delivery_id, contact.id)
    updated = respond_to_quote_delivery(
        db,
        delivery=delivery,
        contact=contact,
        accepted=bool(payload.accepted),
        decline_reason=payload.decline_reason,
    )
    return _quote_delivery_view(db, updated)


@router.get("/quote-deliveries/{delivery_id}/file")
def portal_download_quote_delivery_file(
    delivery_id: uuid.UUID,
    download: bool = Query(default=False),
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
):
    return download_quote_delivery_file_service(
        delivery_id, download=download, contact=contact, db=db
    )


@router.get("/notification-settings", response_model=ContactPortalNotificationPrefsOut)
def portal_notification_settings(
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> ContactPortalNotificationPrefsOut:
    require_portal_client_audience(session)
    row = contact_notification_access(db, contact.id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification settings are not available for this sign-in")
    return notification_prefs_out(row)


@router.patch("/notification-settings", response_model=ContactPortalNotificationPrefsOut)
def portal_update_notification_settings(
    payload: ContactPortalNotificationPrefsIn,
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> ContactPortalNotificationPrefsOut:
    require_portal_client_audience(session)
    if session.staff_preview:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Notification settings cannot be changed in preview")
    row = contact_notification_access(db, contact.id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification settings are not available for this sign-in")
    return apply_contact_notification_prefs(db, row, payload)


@router.get("/session", response_model=PortalSessionOut)
def portal_session(
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> PortalSessionOut:
    return portal_session_service(contact, session, db)


@router.get("/grants/{grant_id}/browse", response_model=PortalBrowseOut)
def portal_browse_grant(
    grant_id: uuid.UUID,
    subfolder: str = Query(default=""),
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> PortalBrowseOut:
    return browse_grant_service(
        grant_id, subfolder=subfolder, contact=contact, session=session, db=db
    )


@router.post("/grants/{grant_id}/viewed", status_code=status.HTTP_204_NO_CONTENT)
def portal_mark_grant_viewed(
    grant_id: uuid.UUID,
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
) -> None:
    from app.portal_grant_views import mark_grant_viewed

    get_grant_for_contact(db, contact_id=contact.id, grant_id=grant_id)
    mark_grant_viewed(db, contact_id=contact.id, grant_id=grant_id)
    db.commit()
    return None


@router.get("/forms", response_model=list[PortalFormPendingOut])
def portal_list_forms(
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> list[PortalFormPendingOut]:
    require_portal_client_audience(session)
    if session.signing_request_id:
        return []
    return list_forms_service(contact, db)


@router.get("/forms/{submission_id}", response_model=PortalFormDetailOut)
def portal_get_form(
    submission_id: uuid.UUID,
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
) -> PortalFormDetailOut:
    """Return a pending form for completion, or a completed/voided form as read-only."""
    sub = get_submission_for_contact(db, submission_id, contact.id)
    if sub.status not in (
        PortalFormSubmissionStatus.pending,
        PortalFormSubmissionStatus.completed,
        PortalFormSubmissionStatus.voided,
        PortalFormSubmissionStatus.superseded,
    ):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Form is not available")
    return PortalFormDetailOut.model_validate(portal_form_detail(db, sub))


@router.get("/forms/{submission_id}/snapshot")
def portal_download_form_snapshot(
    submission_id: uuid.UUID,
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
) -> FileResponse:
    """Download the completed-form DOCX snapshot for the submitting contact."""
    from app.portal_form_service import download_submission_snapshot

    return download_submission_snapshot(db, submission_id=submission_id, contact=contact)


@router.put("/forms/{submission_id}/draft", response_model=PortalFormDetailOut)
def portal_save_form_draft(
    submission_id: uuid.UUID,
    payload: PortalFormSubmitIn,
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> PortalFormDetailOut:
    from app.portal_form_service import portal_form_detail, save_draft_responses

    require_portal_client_write(session)
    sub = get_submission_for_contact(db, submission_id, contact.id)
    updated = save_draft_responses(db, submission=sub, contact=contact, responses_in=payload.responses or {})
    db.commit()
    db.refresh(updated)
    return PortalFormDetailOut.model_validate(portal_form_detail(db, updated))


@router.post("/forms/{submission_id}/submit", response_model=PortalFormSubmissionOut)
def portal_submit_form(
    submission_id: uuid.UUID,
    payload: PortalFormSubmitIn,
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> PortalFormSubmissionOut:
    from app.portal_form_service import submission_out

    require_portal_client_write(session)
    sub = get_submission_for_contact(db, submission_id, contact.id)
    updated = complete_submission(db, submission=sub, contact=contact, responses_in=payload.responses or {})
    db.commit()
    db.refresh(updated)
    return PortalFormSubmissionOut.model_validate(submission_out(db, updated))


@router.post("/forms/{submission_id}/upload")
async def portal_upload_form_file(
    submission_id: uuid.UUID,
    field_key: str = Query(..., min_length=1, max_length=80),
    upload: UploadFile = FastAPIFile(...),
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> dict:
    require_portal_client_write(session)
    sub = get_submission_for_contact(db, submission_id, contact.id)
    result = await upload_submission_file(db, submission=sub, field_key=field_key, upload=upload, contact=contact)
    result.pop("abs_path", None)
    try:
        db.commit()
    except Exception:
        # A lost commit acknowledgement is ambiguous: retain bytes for recovery.
        raise
    return result


@router.delete("/forms/{submission_id}/upload")
def portal_remove_form_file(
    submission_id: uuid.UUID,
    field_key: str = Query(..., min_length=1, max_length=80),
    file_id: uuid.UUID = Query(...),
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> dict:
    from app.portal_form_service import remove_submission_file

    require_portal_client_write(session)
    sub = get_submission_for_contact(db, submission_id, contact.id)
    result = remove_submission_file(
        db, submission=sub, field_key=field_key, file_id=file_id, contact=contact
    )
    db.commit()
    return result


@router.get("/grants/{grant_id}/files", response_model=list[PortalFileOut])
def portal_list_files(
    grant_id: uuid.UUID,
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
) -> list[PortalFileOut]:
    return list_files_service(grant_id, contact, db)


@router.get("/grants/{grant_id}/files/download-zip")
def portal_download_grant_zip(
    grant_id: uuid.UUID,
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
):
    return download_grant_zip_service(grant_id, contact, db)


@router.get("/grants/{grant_id}/files/{file_id}")
def portal_download_file(
    grant_id: uuid.UUID,
    file_id: uuid.UUID,
    download: bool = Query(default=False),
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
):
    return download_file_service(grant_id, file_id, download=download, contact=contact, db=db)


@router.post("/grants/{grant_id}/files/{file_id}/open-token")
def portal_issue_file_open_token(
    grant_id: uuid.UUID,
    file_id: uuid.UUID,
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    return issue_file_open_token_service(grant_id, file_id, contact, db)


@router.get("/grants/{grant_id}/files/{file_id}/open")
def portal_open_file_with_token(
    grant_id: uuid.UUID,
    file_id: uuid.UUID,
    token: str = Query(..., min_length=1),
    db: Session = Depends(get_db),
):
    return open_file_with_token_service(grant_id, file_id, token, db)


@router.post("/grants/{grant_id}/files", response_model=PortalFileOut, status_code=status.HTTP_201_CREATED)
def portal_upload_file(
    grant_id: uuid.UUID,
    upload: UploadFile = FastAPIFile(...),
    folder: str = Form(default=""),
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> PortalFileOut:
    return upload_file_service(
        grant_id, upload, folder=folder, contact=contact, session=session, db=db
    )


@router.get("/signing-requests", response_model=list[PortalDocusignSigningOut])
def portal_list_signing_requests(
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
) -> list[PortalDocusignSigningOut]:
    out: list[PortalDocusignSigningOut] = []
    for req, _recip in list_pending_docusign_for_contact(db, contact.id):
        sync_envelope_status(db, req)
        if req.status.value != "pending":
            continue
        view = docusign_portal_signing_view(db, req, contact_id=contact.id)
        if view is None:
            continue
        out.append(PortalDocusignSigningOut(**view))
    return out


class PortalSignStartOut(BaseModel):
    url: str


@router.post("/signing-requests/{request_id}/start", response_model=PortalSignStartOut)
def portal_start_signing(
    request_id: uuid.UUID,
    contact: Contact = Depends(get_portal_write_contact),
    db: Session = Depends(get_db),
) -> PortalSignStartOut:
    req = db.get(DocusignSigningRequest, request_id)
    if req is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Signing request not found")
    view = docusign_portal_signing_view(db, req, contact_id=contact.id)
    if view is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="DocuSign is not available",
        )
    recipient = get_recipient_by_sign_token(db, view["sign_token"])
    if recipient is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Recipient not found")
    try:
        url = create_signing_redirect_url(db, recipient)
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    return PortalSignStartOut(url=url)


@router.post("/canary-sign-exchange", response_model=PortalCanarySignExchangeOut)
def portal_canary_sign_exchange(
    payload: PortalCanarySignExchangeIn,
    request: Request,
    db: Session = Depends(get_db),
) -> PortalCanarySignExchangeOut:
    return portal_canary_sign_exchange_service(
        payload, db, ip=client_ip_from_request(request), ua=request.headers.get("user-agent"),
    )


@router.get("/canary-sign", response_model=list[PortalCanarySignOut])
def portal_list_canary_sign(
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
) -> list[PortalCanarySignOut]:
    return [
        PortalCanarySignOut(**canary_portal_signing_view(db, req, recipient=recip))
        for req, recip in list_canary_sign_for_contact(db, contact.id)
    ]


@router.get("/canary-sign/{request_id}", response_model=PortalCanarySignOut)
def portal_get_canary_sign(
    request_id: uuid.UUID,
    request: Request,
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> PortalCanarySignOut:
    req, recip = canary_request_for_contact(db, request_id, contact.id)
    if not session.staff_preview:
        ip = client_ip_from_request(request)
        ua = request.headers.get("user-agent")
        canary_record_view(db, req, recip, ip=ip, ua=ua)
    return PortalCanarySignOut(**canary_portal_signing_view(db, req, recipient=recip))


@router.get("/canary-sign/{request_id}/pdf")
def portal_canary_sign_pdf(
    request_id: uuid.UUID,
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
):
    return canary_sign_pdf_service(request_id, contact, db)


@router.get("/canary-sign/{request_id}/signed-pdf")
def portal_canary_sign_signed_pdf(
    request_id: uuid.UUID,
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
):
    return canary_sign_signed_pdf_service(request_id, contact, db)


@router.get("/canary-sign/{request_id}/certificate")
def portal_canary_sign_certificate(
    request_id: uuid.UUID,
    contact: Contact = Depends(get_portal_contact),
    db: Session = Depends(get_db),
):
    return canary_sign_certificate_pdf_service(request_id, contact, db)


@router.post("/canary-sign/{request_id}/form/lock", response_model=PortalCanarySignOut)
def portal_canary_sign_form_lock(
    request_id: uuid.UUID,
    request: Request,
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> PortalCanarySignOut:
    require_portal_client_write(session)
    req, recip = canary_request_for_contact(db, request_id, contact.id)
    ip = client_ip_from_request(request)
    ua = request.headers.get("user-agent")
    updated = canary_claim_form_lock(db, req, recip, ip=ip, ua=ua)
    return PortalCanarySignOut(**canary_portal_signing_view(db, updated, contact_id=contact.id))


@router.put("/canary-sign/{request_id}/form/responses", response_model=PortalCanarySignOut)
def portal_canary_sign_form_responses(
    request_id: uuid.UUID,
    payload: PortalCanarySignFormResponsesIn,
    request: Request,
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> PortalCanarySignOut:
    require_portal_client_write(session)
    req, recip = canary_request_for_contact(db, request_id, contact.id)
    ip = client_ip_from_request(request)
    ua = request.headers.get("user-agent")
    updated = canary_save_form_responses(
        db,
        req,
        recip,
        payload.responses or {},
        ip=ip,
        ua=ua,
    )
    return PortalCanarySignOut(**canary_portal_signing_view(db, updated, contact_id=contact.id))


@router.post("/canary-sign/{request_id}/sign", response_model=PortalCanarySignOut)
def portal_canary_sign_submit(
    request_id: uuid.UUID,
    payload: PortalCanarySignSubmitIn,
    request: Request,
    background_tasks: BackgroundTasks,
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> PortalCanarySignOut:
    require_portal_client_write(session)
    req, recip = canary_request_for_contact(db, request_id, contact.id)
    ip = client_ip_from_request(request)
    ua = request.headers.get("user-agent")
    updated = canary_submit_signature(
        db,
        req,
        recip,
        field_values=payload.field_values or {},
        form_responses=payload.form_responses,
        ip=ip,
        ua=ua,
        consent=bool(payload.consent),
        consent_version=payload.consent_version if "consent" in payload.model_fields_set else None,
        access_method="signing invitation" if session.resource_kind == "sign" and session.invitation else "client portal session",
    )
    from app.canary_sign_delivery import dispatch_request
    if updated.sent_by_user_id:
        background_tasks.add_task(dispatch_request, updated.id, updated.sent_by_user_id)
    return PortalCanarySignOut(**canary_portal_signing_view(db, updated, contact_id=contact.id))


@router.post("/canary-sign/{request_id}/decline", response_model=PortalCanarySignOut)
def portal_canary_sign_decline(
    request_id: uuid.UUID,
    payload: PortalCanarySignDeclineIn,
    request: Request,
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> PortalCanarySignOut:
    require_portal_client_write(session)
    req, recip = canary_request_for_contact(db, request_id, contact.id)
    ip = client_ip_from_request(request)
    ua = request.headers.get("user-agent")
    updated = canary_decline_signing(
        db,
        req,
        recip,
        reason=(payload.reason or "").strip(),
        ip=ip,
        ua=ua,
    )
    return PortalCanarySignOut(**canary_portal_signing_view(db, updated, contact_id=contact.id))


@router.get("/client-actions", response_model=PortalClientActionsOut)
def portal_client_actions(
    contact: Contact = Depends(get_portal_contact),
    session: PortalSessionPayload = Depends(get_portal_session),
    db: Session = Depends(get_db),
) -> PortalClientActionsOut:
    require_portal_client_audience(session)
    return client_actions_service(contact, db)
