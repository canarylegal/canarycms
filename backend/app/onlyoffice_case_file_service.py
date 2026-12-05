"""ONLYOFFICE in-browser editing for case files."""

from __future__ import annotations
from app.document_operations import document_operation

from app.document_durability import lock_document, stage_document_bytes, safe_path

from app.onlyoffice_force_save import oo_save_status as save_attempt_status

import logging
import os
import re
import secrets
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

import jwt as pyjwt
from fastapi import HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.audit import log_event
from app.canary_public_url import onlyoffice_browser_public_base
from app.deps import require_case_access
from app.desktop_edit_session import acquire_file_edit_session, ensure_session_document_key
from app.feature_flags import onlyoffice_editor_customization, open_pdf_in_onlyoffice
from app.file_storage import FILES_ROOT, ensure_files_root
from app.models import File as DbFile, FileEditSession, User
from app.onlyoffice_file_types import (
    _ONLYOFFICE_DOC_PERMISSIONS,
    _correct_file_type,
    _onlyoffice_types_for_file,
)
from app.onlyoffice_force_save import (
    OoForceSavePhase,
    oo_force_save_arm,
    oo_force_save_command_service,
    oo_force_save_issue_command,
    oo_force_save_wait,
)
from app.onlyoffice_ssrf_url import default_internal_base_for_ds, normalize_onlyoffice_ssrf_base
from app.portal_notifications import notify_portal_contacts_files_added_batch
from app.routers.onlyoffice import (
    create_case_file_from_onlyoffice_pdf_export,
    persist_onlyoffice_browser_url_to_file,
)
from app.schemas import (
    OnlyofficeEditorConfigOut,
    OoExportPdfIn,
    OoExportPdfOut,
    OoPersistDownloadIn,
    PublishComposeIn,
)

log = logging.getLogger(__name__)


def _redact_webdav_url_for_log(url: str) -> str:
    """Avoid leaking session tokens in logs."""
    return re.sub(r"(/webdav/sessions/)[^/]+(/[^/]+)$", r"\1<token>\2", url)


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _onlyoffice_view_config(
    case_id: uuid.UUID,
    file_id: uuid.UUID,
    request: Request,
    response: Response,
    user: User,
    db: Session,
    secret: str,
    ds_public: str,
    internal: str,
) -> OnlyofficeEditorConfigOut:
    """Read-only OnlyOffice config. Does not take an edit lock."""
    from app.upload_scanning import require_available
    from datetime import timedelta

    row = db.get(DbFile, file_id)
    if not row or row.case_id != case_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")
    require_available(row)
    ensure_files_root()
    src = (FILES_ROOT / row.storage_path).resolve()
    types = _onlyoffice_types_for_file(row.original_filename)
    if not types:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This file type is not supported by the in-browser editor.",
        )
    doc_type, file_type = types
    file_type = _correct_file_type(file_type, src)
    exp = _utcnow() + timedelta(minutes=20)
    view_token = pyjwt.encode(
        {"purpose": "oo-view", "file_id": str(file_id), "case_id": str(case_id), "exp": exp},
        secret,
        algorithm="HS256",
    )
    if isinstance(view_token, bytes):
        view_token = view_token.decode("utf-8")
    fn = Path(row.original_filename).name
    enc = quote(fn, safe="")
    doc_explicit = (os.getenv("ONLYOFFICE_DOCUMENT_URL") or "").strip().rstrip("/")
    doc_base = (normalize_onlyoffice_ssrf_base(doc_explicit) if doc_explicit else "") or internal
    doc_url_for_ds = f"{doc_base}/onlyoffice/view/{view_token}/{enc}"
    doc_url_for_browser = f"{onlyoffice_browser_public_base(request)}/onlyoffice/view/{view_token}/{enc}"
    permissions = dict(_ONLYOFFICE_DOC_PERMISSIONS)
    permissions.update({
        "comment": False,
        "edit": False,
        "fillForms": False,
        "modifyContentControl": False,
        "modifyFilter": False,
        "review": False,
    })
    customization = onlyoffice_editor_customization(file_type=file_type)
    customization["forcesave"] = False
    doc_key = f"view_{file_id}_{row.version or 1}_{secrets.token_hex(4)}"
    jwt_payload: dict = {
        "documentType": doc_type,
        "document": {
            "title": fn,
            "url": doc_url_for_ds,
            "fileType": file_type,
            "key": doc_key,
            "permissions": permissions,
        },
        "editorConfig": {
            "mode": "view",
            "lang": "en-GB",
            "region": "en-GB",
            "location": "en-GB",
            "callbackUrl": f"{internal}/onlyoffice/view-callback",
            "user": {"id": str(user.id), "name": user.display_name or user.email, "group": "Canary"},
            "customization": customization,
        },
    }
    token = pyjwt.encode(jwt_payload, secret, algorithm="HS256")
    if isinstance(token, bytes):
        token = token.decode("utf-8")
    browser_document = dict(jwt_payload["document"])
    browser_document["url"] = doc_url_for_browser
    response.headers["Cache-Control"] = "no-store"
    log_event(
        db,
        actor_user_id=user.id,
        action="case.file.onlyoffice_view",
        entity_type="file",
        entity_id=str(row.id),
        meta={"case_id": str(case_id)},
    )
    return OnlyofficeEditorConfigOut(
        document_server_url=ds_public,
        token=token,
        document_type=doc_type,
        document=browser_document,
        editor_config=jwt_payload["editorConfig"],
        oo_compose_pending=bool(row.oo_compose_pending),
        folder_path=row.folder_path or "",
        original_filename=row.original_filename,
    )


def get_onlyoffice_editor_config(
    case_id: uuid.UUID,
    file_id: uuid.UUID,
    request: Request,
    response: Response,
    user: User,
    db: Session,
    *,
    access: str = "edit",
) -> OnlyofficeEditorConfigOut:
    require_case_access(case_id, user, db)
    secret = (os.getenv("ONLYOFFICE_JWT_SECRET") or "").strip()
    ds_public = (os.getenv("ONLYOFFICE_DS_PUBLIC_URL") or "").strip().rstrip("/")
    # DS→Canary: prefer explicit ONLYOFFICE_APP_URL_INTERNAL, else resolved IPv4 for `backend` (see onlyoffice_ssrf_url).
    internal = default_internal_base_for_ds()
    if not secret or not ds_public:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "In-browser editing is not configured. Set ONLYOFFICE_JWT_SECRET, "
                "and ONLYOFFICE_DS_PUBLIC_URL (see docker-compose)."
            ),
        )

    if access == "view":
        return _onlyoffice_view_config(case_id, file_id, request, response, user, db, secret, ds_public, internal)

    sess, row = acquire_file_edit_session(db, case_id=case_id, file_id=file_id, user=user)

    # Create a backup of the pre-edit content so the user can discard changes.
    ensure_files_root()
    src = (FILES_ROOT / row.storage_path).resolve()
    try:
        backup = Path(str(src) + ".oo_backup")
        if src.exists() and not backup.exists():
            shutil.copy2(src, backup)
    except Exception as exc:
        log.warning("Could not create OnlyOffice backup for file %s: %s", row.id, exc)

    types = _onlyoffice_types_for_file(row.original_filename)
    if not types:
        ext = Path(row.original_filename or "").suffix.lower().lstrip(".")
        mt = (row.mime_type or "").lower()
        if not open_pdf_in_onlyoffice() and (
            ext == "pdf" or mt == "application/pdf" or mt.endswith("/pdf")
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="PDF files open in your browser from the case documents list, not in the in-browser editor.",
            )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This file type is not supported by the in-browser editor.",
        )
    doc_type, file_type = types
    # Correct fileType when the extension claims old binary format but the file is actually OOXML/ZIP.
    # e.g. a .DOC file that is really a DOCX (Word 2007+) - OO DS reports "download failed" otherwise.
    file_type = _correct_file_type(file_type, src)

    def _base(env_name: str) -> str:
        return (os.getenv(env_name) or "").strip().rstrip("/")

    # Document Server downloads document.url from *inside* the onlyoffice container. Must use a Docker-reachable
    # base (usually http://backend:8000). CANARY_PUBLIC_URL / host LAN IPs belong in browser document links only.
    doc_explicit = _base("ONLYOFFICE_DOCUMENT_URL")
    doc_base = (normalize_onlyoffice_ssrf_base(doc_explicit) if doc_explicit else "") or internal
    cb_url = f"{internal}/onlyoffice/callback?case_id={case_id}&file_id={file_id}"

    fn = Path(row.original_filename).name
    enc = quote(fn, safe="")
    # DS downloads document.url server-side (inside Docker); must use the Docker-reachable base.
    doc_url_for_ds = f"{doc_base}/webdav/sessions/{sess.token}/{enc}"
    # Plain (non-JWT) document.url.
    #
    # IMPORTANT: do NOT run SSRF normalization for the browser URL.
    # Normalization rewrites many private-ish IP ranges to `http://backend:8000` so the
    # Document Server container can fetch. That rewrite breaks the browser-side iframe because
    # the browser cannot reach Docker-internal hosts.
    #
    # Prefer the browser's actual origin when proxied (Vite/nginx X-Forwarded-Host) so client-side
    # ONLYOFFICE fetches (e.g. print preview) do not target localhost:8000 while the tab is on :5173.
    _plain_base = onlyoffice_browser_public_base(request)
    doc_url_for_browser = f"{_plain_base}/webdav/sessions/{sess.token}/{enc}"

    if doc_base != internal:
        log.info(
            "onlyoffice_config file_id=%s document_base=%s callback_base=%s (DS must fetch document_url; "
            "watch backend logs for the document download)",
            row.id,
            doc_base,
            internal,
        )
    else:
        log.info(
            "onlyoffice_config file_id=%s document_base=callback_base=%s - expect the document download from DS",
            row.id,
            internal,
        )
    doc_key = ensure_session_document_key(
        db,
        sess,
        candidate=f"{file_id}_{row.version or 1}_{secrets.token_hex(6)}",
    )

    # JWT must mirror the browser config (document + editorConfig + documentType). Omitting
    # documentType breaks PDF opens when JWT is enabled - DocsAPI reports invalid documentType.
    # Do not add type/width/height to the JWT (those break validation on some DS builds).
    #
    # ``lang``: Use ``en-GB`` so the editor uses British English (interface + document language defaults on DS 7.2+).
    # Two-letter ``en`` maps to US-centric behaviour and shows “English (United States)” for the document.
    # ``region``: ``en-GB`` for UK date/currency (spreadsheets) and measurement defaults where applicable.
    # The .docx should also set ``w:docDefaults`` to en-GB - see ``docx_util.ensure_docx_proofing_language_en_gb_bytes``.
    #
    # JWT document.url = Docker-internal URL (DS validates JWT and uses this to fetch the file).
    # Plain document.url = public URL (browser JS uses this; cannot reach Docker-internal hosts).
    # DS extracts document.url from the JWT, so the mismatch is intentional and harmless.
    jwt_payload: dict = {
        "documentType": doc_type,
        "document": {
            "title": fn,
            "url": doc_url_for_ds,
            "fileType": file_type,
            "key": doc_key,
            "permissions": dict(_ONLYOFFICE_DOC_PERMISSIONS),
        },
        "editorConfig": {
            "mode": "edit",
            "lang": "en-GB",
            "region": "en-GB",
            "location": "en-GB",
            "callbackUrl": cb_url,
            "user": {
                "id": str(user.id),
                "name": user.display_name or user.email,
                "group": "Canary",
            },
            "customization": onlyoffice_editor_customization(file_type=file_type),
        },
    }
    # PyJWT matches what ONLYOFFICE Document Server (Node jsonwebtoken) expects better than python-jose.
    token = pyjwt.encode(jwt_payload, secret, algorithm="HS256")
    if isinstance(token, bytes):
        token = token.decode("utf-8")

    # Plain document dict for the browser: swap in the public URL so the browser can reach it.
    browser_document = dict(jwt_payload["document"])
    browser_document["url"] = doc_url_for_browser

    log.warning(
        "onlyoffice_jwt_built file_id=%s ds_doc_url=%s browser_doc_url=%s callback=%s",
        row.id,
        _redact_webdav_url_for_log(doc_url_for_ds),
        _redact_webdav_url_for_log(doc_url_for_browser),
        cb_url,
    )
    # Visible in browser DevTools → Network → onlyoffice-config → Response headers (token redacted).
    response.headers["X-Canary-Onlyoffice-Webdav-Url"] = _redact_webdav_url_for_log(doc_url_for_browser)
    response.headers["X-Canary-Onlyoffice-Document-Type"] = doc_type

    response.headers["Cache-Control"] = "no-store"

    log_event(
        db,
        actor_user_id=user.id,
        action="case.file.onlyoffice_open",
        entity_type="file",
        entity_id=str(row.id),
        meta={"case_id": str(case_id)},
    )

    return OnlyofficeEditorConfigOut(
        document_server_url=ds_public,
        token=token,
        document_type=doc_type,
        document=browser_document,
        editor_config=jwt_payload["editorConfig"],
        oo_compose_pending=bool(row.oo_compose_pending),
        folder_path=row.folder_path or "",
        original_filename=row.original_filename,
    )


async def oo_force_save(
    case_id: uuid.UUID,
    file_id: uuid.UUID,
    doc_key: str,
    phase: OoForceSavePhase,
    base_version: int | None,
    user: User,
    db: Session,
    attempt_id: uuid.UUID | None = None,
):
    """Persist in-browser ONLYOFFICE edits to Canary storage.

    Preferred flow: arm → CommandService with attempt_id → poll that attempt.
    """
    require_case_access(case_id, user, db)
    row = db.get(DbFile, file_id)
    if not row or row.case_id != case_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")

    if phase in ("arm", "command", "command_wait"):
        from app.desktop_edit_session import require_user_active_edit_session, session_matches_document_key
        session = require_user_active_edit_session(db, row.id, user)
        if not session_matches_document_key(session, doc_key):
            raise HTTPException(409, "The editor session changed. Reload before saving.")

    if phase == "arm":
        base = oo_force_save_arm(db, row, doc_key)
        return JSONResponse({"base_version": base, "attempt_id": str(row.oo_save_attempt_id)})

    if phase == "wait":
        if base_version is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="base_version is required when phase=wait",
            )
        await oo_force_save_wait(db, row, base_version=base_version, attempt_id=attempt_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    if phase == "command":
        await oo_force_save_issue_command(db, row, doc_key=doc_key, file_id=file_id, attempt_id=attempt_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    if phase == "command_wait":
        await oo_force_save_command_service(db, row, doc_key=doc_key, file_id=file_id, attempt_id=attempt_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Unknown phase: {phase}")


@document_operation("create.pdf")
async def oo_export_pdf(
    case_id: uuid.UUID,
    file_id: uuid.UUID,
    body: OoExportPdfIn,
    user: User,
    db: Session,
) -> OoExportPdfOut:
    """Save ONLYOFFICE ``downloadAs('pdf')`` as a new case file (does not replace the source document)."""
    require_case_access(case_id, user, db)
    row = db.get(DbFile, file_id)
    if not row or row.case_id != case_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")
    from app.desktop_edit_session import require_user_active_edit_session
    require_user_active_edit_session(db, file_id, user)
    created = await create_case_file_from_onlyoffice_pdf_export(
        db,
        row,
        browser_url=body.browser_url,
        case_id=case_id,
        user=user,
        filename=body.filename,
    )
    return OoExportPdfOut(file_id=created.id, original_filename=created.original_filename)


async def oo_persist_download(
    case_id: uuid.UUID,
    file_id: uuid.UUID,
    body: OoPersistDownloadIn,
    user: User,
    db: Session,
) -> None:
    """Persist ONLYOFFICE ``downloadAs`` export bytes to case file storage (PDF and Office)."""
    from app.desktop_edit_session import require_user_active_edit_session

    require_case_access(case_id, user, db)
    row = db.get(DbFile, file_id)
    if not row or row.case_id != case_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")
    require_user_active_edit_session(db, file_id, user)
    await persist_onlyoffice_browser_url_to_file(
        db,
        row,
        browser_url=body.browser_url,
        attempt_id=body.attempt_id,
        case_id=case_id,
        precedent_id=None,
        actor_user_id=user.id,
    )


def oo_save_status(
    case_id: uuid.UUID,
    file_id: uuid.UUID,
    base_version: int,
    user: User,
    db: Session,
    attempt_id: uuid.UUID | None = None,
) -> dict[str, int | bool | str | None]:
    """Poll whether the matching save attempt committed document bytes."""
    require_case_access(case_id, user, db)
    row = db.get(DbFile, file_id)
    if not row or row.case_id != case_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")
    return save_attempt_status(row, base_version, attempt_id)


def publish_compose_office_file(
    case_id: uuid.UUID,
    file_id: uuid.UUID,
    payload: PublishComposeIn | None,
    user: User,
    db: Session,
) -> None:
    """Show a compose-office document in the case file list (after OnlyOffice Save Changes).

    Idempotent: if the file is not a pending compose, succeeds with no change.
    """
    require_case_access(case_id, user, db)
    row = db.get(DbFile, file_id)
    if not row or row.case_id != case_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")
    if not row.oo_compose_pending:
        return
    from app.desktop_edit_session import require_user_active_edit_session
    require_user_active_edit_session(db, file_id, user)
    row.oo_compose_pending = False
    row.updated_at = _utcnow()
    db.add(row)
    log_event(
        db,
        actor_user_id=user.id,
        action="case.file.compose_publish",
        entity_type="file",
        entity_id=str(row.id),
        meta={"case_id": str(case_id)},
    )
    db.commit()
    if payload and payload.notify_portal_contacts:
        notify_portal_contacts_files_added_batch(
            db,
            case_id=case_id,
            folder_path=row.folder_path or "",
            filenames=[row.original_filename],
            actor_user_id=user.id,
        )


def discard_onlyoffice_edit(
    case_id: uuid.UUID,
    file_id: uuid.UUID,
    user: User,
    db: Session,
) -> None:
    """Discard in-browser edits: restore pre-edit backup and release the edit session."""
    require_case_access(case_id, user, db)
    row = db.get(DbFile, file_id)
    if not row or row.case_id != case_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")

    now = _utcnow()
    sess = db.execute(
        select(FileEditSession).where(
            FileEditSession.file_id == file_id,
            FileEditSession.user_id == user.id,
            FileEditSession.released_at.is_(None),
        )
    ).scalars().first()
    if sess is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No active edit session")

    if row.oo_compose_pending:
        # Keep the draft row. Closing before the first confirmed save must not
        # delete it or create a replacement on the next open.
        sess.released_at = now
        db.add(sess)
        from app.file_edit_lock_service import approve_pending_lock_requests

        approve_pending_lock_requests(db, file_id=file_id, holder_user_id=user.id, now=now)
        log_event(
            db,
            actor_user_id=user.id,
            action="case.file.compose_discard",
            entity_type="file",
            entity_id=str(row.id),
            meta={"case_id": str(case_id), "filename": row.original_filename, "retained": True},
        )
        db.commit()
        return

    if row.oo_force_save_pending:
        row.oo_force_save_pending = False
        db.add(row)

    # Publish restored bytes transactionally; failure leaves the session open.
    row = lock_document(db, row)
    row.oo_force_save_pending = False
    row.oo_save_state = "failed"
    ensure_files_root()
    abs_path = safe_path(FILES_ROOT, row.storage_path)
    backup = Path(str(abs_path) + ".oo_backup")
    if backup.exists():
        stage_document_bytes(db, row, backup.read_bytes(), root=FILES_ROOT, kind="discard")
        row.version = (row.version or 1) + 1
        row.updated_at = now

    sess.released_at = now
    db.add(sess)
    from app.file_edit_lock_service import approve_pending_lock_requests

    approve_pending_lock_requests(db, file_id=file_id, holder_user_id=user.id, now=now)
    log_event(
        db,
        actor_user_id=user.id,
        action="case.file.onlyoffice_discard",
        entity_type="file",
        entity_id=str(row.id),
        meta={"case_id": str(case_id)},
    )
    db.commit()


def release_desktop_edit(
    case_id: uuid.UUID,
    file_id: uuid.UUID,
    user: User,
    db: Session,
) -> None:
    require_case_access(case_id, user, db)
    row = db.get(DbFile, file_id)
    if not row or row.case_id != case_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found")

    row = lock_document(db, row)
    now = _utcnow()
    sessions = (
        db.execute(
            select(FileEditSession).where(
                FileEditSession.file_id == file_id,
                FileEditSession.user_id == user.id,
                FileEditSession.released_at.is_(None),
                FileEditSession.expires_at > now,
            )
        )
        .scalars()
        .all()
    )
    for s in sessions:
        s.released_at = now
        db.add(s)
    # Release fails an in-flight save; it never confirms bytes that were not persisted.
    had_pending = bool(sessions and row.oo_force_save_pending)
    if had_pending:
        row.oo_save_state = "failed"
        row.oo_force_save_pending = False
        row.updated_at = now
        db.add(row)
    if sessions or had_pending:
        log_event(
            db,
            actor_user_id=user.id,
            action="case.file.release_edit",
            entity_type="file",
            entity_id=str(file_id),
            meta={"case_id": str(case_id)},
        )
    if sessions:
        from app.file_edit_lock_service import approve_pending_lock_requests

        approve_pending_lock_requests(db, file_id=file_id, holder_user_id=user.id, now=now)
    db.commit()
    return None
