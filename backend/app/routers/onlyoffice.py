"""
ONLYOFFICE Document Server callback (save). Document URL uses the same edit-session token as checkout.

Canary print staging: ``downloadAs('pdf')`` and native print both yield DS URLs under ``/cache/files/…``
or ``/printfile/…``. The backend fetches those only on the internal DS base (SSRF-safe); the SPA
``/oo-print`` route loads PDF.js and ``window.print()`` using staged bytes from ``/onlyoffice/print-staged-pdf``
so Firefox does not hand off ``application/pdf`` to the global PDF handler.
"""

from __future__ import annotations

import asyncio
from app.document_io import run_document_io
from app.document_durability import create_document_bytes

from app.document_durability import lock_document, stage_document_bytes

import json
import logging
import os
import re
import threading
import time
import uuid
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from typing import Any
from urllib.parse import urlparse, urlunparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response
import jwt
from jwt import PyJWTError as JWTError
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import get_current_user
from app.file_storage import (
    FILES_ROOT,
    case_file_paths,
    commit_keeping_stored_file,
    ensure_files_root,
    path_is_under_files_root,
)
from app.models import FeeScale, File as DbFile, FileCategory, Precedent, User
from app.audit import log_event
from app.feature_flags import onlyoffice_callback_require_jwt
from app.docx_util import finalize_stored_docx_bytes, normalize_onlyoffice_persisted_docx_bytes

router = APIRouter(prefix="/onlyoffice", tags=["onlyoffice"])
log = logging.getLogger(__name__)

# Docker service names that are already reachable from the backend container.
_OO_INTERNAL_HOSTS = {"onlyoffice", "canary-onlyoffice"}


def _safe_url_for_log(url: str | None) -> str:
    """Log scheme/host/path only - drop query, fragment, and userinfo (DS tokens)."""
    raw = (url or "").strip()
    if not raw:
        return "-"
    try:
        p = urlparse(raw)
        host = p.hostname or "-"
        if p.port:
            host = f"{host}:{p.port}"
        path = p.path or "/"
        return f"{p.scheme or 'http'}://{host}{path}"
    except Exception:
        return "<unparseable-url>"


def _strip_ds_reverse_proxy_prefix(path: str) -> str:
    """Strip the public site path prefix where DS is mounted (e.g. /office-ds).

    Callback URLs often look like ``https://app/office-ds/cache/...``. The Document Server
    container serves ``/cache/...`` at its HTTP root, not ``/office-ds/cache/...``, so the
    backend must fetch ``http://onlyoffice/cache/...`` - not ``http://onlyoffice/office-ds/...``
    (which returns 404).

    Override with env ``ONLYOFFICE_DS_PATH_PREFIX_STRIP`` (default ``/office-ds``). Set the
    variable to an empty string to disable stripping.
    """
    env_val = os.getenv("ONLYOFFICE_DS_PATH_PREFIX_STRIP")
    if env_val is not None and env_val.strip() == "":
        return path
    raw = (env_val if env_val is not None else "/office-ds").strip()
    if not raw or raw == "/":
        return path
    prefix = raw.rstrip("/")
    p = path if path.startswith("/") else f"/{path}"
    if p == prefix:
        return "/"
    if p.startswith(prefix + "/"):
        return p[len(prefix) :] or "/"
    return p


def _rewrite_oo_download_url(url: str) -> str:
    """Rewrite the OO DS download URL so the backend container can reach it.

    OO DS embeds the browser's X-Forwarded-Host (e.g. localhost:5173) in its callback payload.
    That URL works from the user's browser but not from inside the backend Docker container.
    Rewrite non-Docker hosts to the OO DS internal URL (default: http://onlyoffice).

    Also strips the reverse-proxy path prefix (``/office-ds``) so internal fetches hit DS paths
    the container actually serves.
    """
    oo_internal = (os.getenv("ONLYOFFICE_DS_INTERNAL_URL") or "http://onlyoffice").strip().rstrip("/")
    try:
        p = urlparse(url)
        host = (p.hostname or "").lower()
        int_host = (urlparse(oo_internal).hostname or "onlyoffice").lower()
        known = _OO_INTERNAL_HOSTS | {int_host}
        path_norm = _strip_ds_reverse_proxy_prefix(p.path or "/")

        if host in known:
            out = urlunparse((p.scheme, p.netloc, path_norm, p.params, p.query, p.fragment))
            if out != url:
                log.info(
                    "_rewrite_oo_download_url (internal host): %s → %s",
                    _safe_url_for_log(url),
                    _safe_url_for_log(out),
                )
            return out

        base = urlparse(oo_internal)
        rewritten = urlunparse(
            (
                base.scheme or "http",
                base.netloc or "onlyoffice",
                path_norm,
                p.params,
                p.query,
                p.fragment,
            )
        )
        log.info(
            "_rewrite_oo_download_url: %s → %s",
            _safe_url_for_log(url),
            _safe_url_for_log(rewritten),
        )
        return rewritten
    except Exception as exc:
        log.warning("_rewrite_oo_download_url failed for %s: %s", _safe_url_for_log(url), exc)
        return url


def _onlyoffice_jwt_secret() -> str:
    return (os.getenv("ONLYOFFICE_JWT_SECRET") or "").strip()


def _decode_callback_payload(request: Request, body: Any) -> dict[str, Any]:
    secret = _onlyoffice_jwt_secret()
    if not secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="ONLYOFFICE JWT secret is not configured",
        )
    if isinstance(body, str):
        try:
            return jwt.decode(body, secret, algorithms=["HS256"], options={"verify_aud": False})
        except JWTError as e:
            log.warning("ONLYOFFICE callback JWT (raw body) failed: %s", e)
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")

    auth = request.headers.get("Authorization") or ""
    if auth.startswith("Bearer "):
        try:
            return jwt.decode(auth[7:], secret, algorithms=["HS256"], options={"verify_aud": False})
        except JWTError:
            pass

    if isinstance(body, dict) and "token" in body:
        try:
            return jwt.decode(
                body["token"],
                secret,
                algorithms=["HS256"],
                options={"verify_aud": False},
            )
        except JWTError as e:
            log.warning("ONLYOFFICE callback JWT failed: %s", e)
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")

    # Unsigned fallback for legacy Document Server builds that omit outbox JWT.
    # Default is require JWT (see onlyoffice_callback_require_jwt). Set
    # ONLYOFFICE_CALLBACK_REQUIRE_JWT=0 only for those legacy installs.
    if isinstance(body, dict) and "status" in body and "key" in body:
        if onlyoffice_callback_require_jwt():
            log.warning(
                "onlyoffice_callback: unsigned payload rejected (JWT required by default; key=%s status=%s)",
                body.get("key"),
                body.get("status"),
            )
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="ONLYOFFICE callback JWT required",
            )
        log.warning(
            "onlyoffice_callback: no JWT in callback body - accepting plain payload "
            "(ONLYOFFICE_CALLBACK_REQUIRE_JWT=0; key=%s status=%s)",
            body.get("key"),
            body.get("status"),
        )
        return body

    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing or invalid JWT")


_PRINT_STAGING_TTL_SECONDS = int(os.getenv("ONLYOFFICE_PRINT_STAGE_TTL_SECONDS", "900"))
_PRINT_STAGING_MAX_BYTES = int(os.getenv("ONLYOFFICE_PRINT_STAGE_MAX_BYTES", str(50 * 1024 * 1024)))
_PRINT_STAGING_MAX_TOTAL_BYTES = int(
    os.getenv("ONLYOFFICE_PRINT_STAGE_MAX_TOTAL_BYTES", str(250 * 1024 * 1024))
)
_PRINT_STAGING_MAX_PER_USER = int(os.getenv("ONLYOFFICE_PRINT_STAGE_MAX_PER_USER", "4"))
_PRINT_JWT_ALG = "HS256"
_PRINT_JWT_PURPOSE = "oo_print_staged"
_PRINT_STORE_LOCK = threading.Lock()
# sid -> (pdf_bytes, expires_at_epoch, owner_user_id)
_PRINT_STORE: dict[str, tuple[bytes, float, str]] = {}


def _print_stage_secret_raw() -> str:
    return (os.getenv("ONLYOFFICE_JWT_SECRET") or "").strip()


def _gc_print_store_unlocked(now: float) -> None:
    dead = [k for k, (_, exp, _) in _PRINT_STORE.items() if exp <= now]
    for k in dead:
        _PRINT_STORE.pop(k, None)


def _print_store_total_bytes_unlocked() -> int:
    return sum(len(data) for data, _, _ in _PRINT_STORE.values())


def _print_store_user_count_unlocked(user_id: str) -> int:
    return sum(1 for _, _, uid in _PRINT_STORE.values() if uid == user_id)


def _print_store_accepts_unlocked(*, user_id: str, new_bytes: int) -> str | None:
    """Return a reject reason, or None if the staged PDF fits budget/quotas."""
    if _print_store_user_count_unlocked(user_id) >= max(1, _PRINT_STAGING_MAX_PER_USER):
        return "per_user_limit"
    if _print_store_total_bytes_unlocked() + new_bytes > max(1, _PRINT_STAGING_MAX_TOTAL_BYTES):
        return "aggregate_limit"
    return None


def _normalized_ds_path_for_print_allowlist(url: str) -> str:
    try:
        p = urlparse(url)
        return _strip_ds_reverse_proxy_prefix(p.path or "/")
    except Exception:
        return ""


def _is_allowed_onlyoffice_ds_fetch_path(path: str) -> bool:
    if not path.startswith("/"):
        path = "/" + path
    parts: list[str] = []
    for seg in path.split("/"):
        if seg in ("", "."):
            continue
        if seg == "..":
            if parts:
                parts.pop()
            else:
                return False
        else:
            parts.append(seg)
    norm = "/" + "/".join(parts)
    return norm.startswith("/printfile/") or norm.startswith("/cache/files/")


def _internal_fetch_url_from_browser(browser_url: str) -> str:
    u = browser_url.strip()
    if not u or not re.match(r"^https?://", u, re.I):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="browser_url must be an http(s) URL",
        )
    rewritten = _rewrite_oo_download_url(u)
    norm_path = _normalized_ds_path_for_print_allowlist(rewritten)
    if not _is_allowed_onlyoffice_ds_fetch_path(norm_path):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="URL must target ONLYOFFICE /printfile/… or /cache/files/…",
        )
    try:
        fu = urlparse(rewritten)
        if fu.scheme not in ("http", "https"):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="invalid URL scheme")
    except HTTPException:
        raise
    except Exception as exc:
        log.warning("print-stage: bad URL %s: %s", _safe_url_for_log(rewritten), exc)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="invalid URL") from exc
    return rewritten


_OO_PERSIST_MAX_BYTES = int(os.getenv("ONLYOFFICE_PERSIST_MAX_BYTES", str(100 * 1024 * 1024)))


def _callback_fetch_url_or_reject(download_url: str) -> str | None:
    """Rewrite to internal DS and require /cache/files/ or /printfile/ paths."""
    fetch_url = _rewrite_oo_download_url(str(download_url))
    norm_path = _normalized_ds_path_for_print_allowlist(fetch_url)
    if not _is_allowed_onlyoffice_ds_fetch_path(norm_path):
        log.warning(
            "onlyoffice_callback: rejected download path %r (rewritten=%s)",
            norm_path,
            _safe_url_for_log(fetch_url),
        )
        return None
    return fetch_url


_OO_DOWNLOAD_TIMEOUT = 120.0


async def _fetch_oo_bytes(fetch_url: str, *, max_bytes: int) -> bytes:
    """One bounded transfer, with a total deadline and deterministic stream closure."""
    try:
        async with asyncio.timeout(_OO_DOWNLOAD_TIMEOUT):
            async with httpx.AsyncClient(timeout=_OO_DOWNLOAD_TIMEOUT, follow_redirects=False, trust_env=False) as client:
                async with client.stream("GET", fetch_url, headers={"Accept-Encoding": "identity"}) as response:
                    response.raise_for_status()
                    if response.headers.get("content-encoding", "identity").lower() not in ("", "identity"):
                        raise HTTPException(502, "Compressed Document Server responses are not supported")
                    raw = bytearray()
                    async for chunk in response.aiter_bytes(chunk_size=min(64 * 1024, max_bytes + 1)):
                        if len(raw) + len(chunk) > max_bytes:
                            raise HTTPException(413, "Document exceeds download size limit")
                        raw.extend(chunk)
                    return bytes(raw)
    except HTTPException:
        raise
    except (httpx.HTTPError, TimeoutError):
        raise HTTPException(502, "Could not fetch document from Document Server") from None


async def _download_oo_document_bytes(fetch_url: str, *, max_bytes: int) -> bytes | None:
    try:
        return await _fetch_oo_bytes(fetch_url, max_bytes=max_bytes)
    except HTTPException:
        log.warning("onlyoffice_callback: bounded document download failed")
        return None


def fix_pdf_form_need_appearances(data: bytes) -> bytes:
    """``downloadAs`` PDFs may store field values without appearance streams.

    Set AcroForm ``/NeedAppearances`` so conforming readers (including ONLYOFFICE on reopen)
    regenerate visible field content instead of showing blanks until focus.
    """

    if not data.startswith(b"%PDF"):
        return data
    try:
        import pikepdf
    except ImportError:
        log.warning("pikepdf not installed; skipping PDF NeedAppearances fix")
        return data
    try:
        with pikepdf.open(BytesIO(data)) as pdf:
            if "/AcroForm" not in pdf.Root:
                return data
            acro = pdf.Root.AcroForm
            if acro is None:
                return data
            acro["/NeedAppearances"] = True
            out = BytesIO()
            pdf.save(out)
            return out.getvalue()
    except Exception as exc:
        log.warning("fix_pdf_form_need_appearances failed: %s", exc)
        return data


def _validate_persist_magic(data: bytes, *, filename: str) -> None:
    ext = Path(filename).suffix.lower()
    if not data:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Empty document")
    if ext == ".pdf":
        if not data.startswith(b"%PDF"):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Response is not a PDF")
    elif ext in (
        ".docx",
        ".docm",
        ".xlsx",
        ".xlsm",
        ".pptx",
        ".pptm",
        ".odt",
        ".ods",
        ".odp",
    ):
        if data[:2] != b"PK":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Response is not a valid Office document",
            )


async def _fetch_onlyoffice_download_bytes(browser_url: str, *, log_label: str) -> bytes:
    fetch_url = _internal_fetch_url_from_browser(browser_url)
    return await _fetch_oo_bytes(fetch_url, max_bytes=_OO_PERSIST_MAX_BYTES)


def allocate_pdf_export_filename(
    db: Session,
    *,
    case_id: uuid.UUID,
    folder_path: str,
    preferred: str,
) -> str:
    """Pick a unique ``.pdf`` name in the same matter folder as the source document."""

    safe = Path(preferred).name
    if not safe.lower().endswith(".pdf"):
        safe = f"{Path(safe).stem}.pdf"
    folder = folder_path or ""
    existing = {
        name
        for (name,) in db.execute(
            select(DbFile.original_filename).where(
                DbFile.case_id == case_id,
                DbFile.folder_path == folder,
                DbFile.category == FileCategory.case_document,
            )
        ).all()
        if name
    }
    if safe not in existing:
        return safe
    stem = Path(safe).stem
    n = 2
    while True:
        candidate = f"{stem} ({n}).pdf"
        if candidate not in existing:
            return candidate
        n += 1


async def create_case_file_from_onlyoffice_pdf_export(
    db: Session,
    source: DbFile,
    *,
    browser_url: str,
    case_id: uuid.UUID,
    user: User,
    filename: str | None = None,
) -> DbFile:
    """Create a new case PDF from ONLYOFFICE ``downloadAs`` (does not modify ``source``)."""

    if Path(source.original_filename).suffix.lower() == ".pdf":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Source document is already a PDF",
        )

    source_id = source.id
    data = await _fetch_onlyoffice_download_bytes(browser_url, log_label="oo-export-pdf")
    from app.upload_scanning import scan_bytes_async
    await scan_bytes_async(data)
    # The remote fetch can outlive permission changes or source deletion.
    db.expire_all()
    from app.deps import require_case_access
    from app.desktop_edit_session import require_user_active_edit_session
    from app.document_durability import lock_document
    require_case_access(case_id, user, db)
    source = db.get(DbFile, source_id)
    if source is None:
        raise HTTPException(404, "Source document not found")
    require_user_active_edit_session(db, source_id, user)
    source = lock_document(db, source)
    if source.case_id != case_id:
        raise HTTPException(404, 'Source document not found')
    _validate_persist_magic(data, filename="export.pdf")
    data = fix_pdf_form_need_appearances(data)

    preferred = (filename or "").strip() or f"{Path(source.original_filename).stem}.pdf"
    out_name = allocate_pdf_export_filename(
        db,
        case_id=case_id,
        folder_path=source.folder_path or "",
        preferred=preferred,
    )

    new_id = uuid.uuid4()
    ensure_files_root()
    paths = create_document_bytes(data, root=FILES_ROOT, file_id=new_id, filename=out_name)

    now = datetime.now(timezone.utc)
    row = DbFile(
        id=new_id,
        case_id=case_id,
        owner_id=user.id,
        category=FileCategory.case_document,
        storage_path=paths.rel_path,
        folder_path=source.folder_path or "",
        parent_file_id=source.id if source.is_portal_quote else None,
        source_imap_mbox=None,
        source_imap_uid=None,
        source_mail_from_name=None,
        source_mail_from_email=None,
        source_mail_is_outbound=None,
        source_internet_message_id=None,
        source_mail_date=None,
        source_outlook_conversation_id=None,
        source_outlook_item_id=None,
        outlook_graph_message_id=None,
        outlook_web_link=None,
        is_pinned=False,
        original_filename=out_name,
        mime_type="application/pdf",
        size_bytes=len(data),
        version=1,
        checksum=paths.checksum,
        is_portal_quote=bool(source.is_portal_quote),
        created_at=now,
        updated_at=now,
    )
    if source.is_portal_quote:
        source.is_portal_quote = False
        source.updated_at = now
        db.add(source)
    db.add(row)
    log_event(
        db,
        actor_user_id=user.id,
        action="case.file.export_pdf",
        entity_type="file",
        entity_id=str(row.id),
        meta={
            "case_id": str(case_id),
            "source_file_id": str(source.id),
            "filename": out_name,
            "size_bytes": len(data),
            "folder": source.folder_path or "",
        },
    )
    db.flush()
    db.refresh(row)
    log.info(
        "oo-export-pdf: created file=%s from source=%s name=%s size=%s",
        row.id,
        source.id,
        out_name,
        len(data),
    )
    return row


async def persist_onlyoffice_browser_url_to_file(
    db: Session,
    row: DbFile,
    *,
    browser_url: str,
    case_id: uuid.UUID | None,
    precedent_id: uuid.UUID | None,
    firm_letterhead_kind: str | None = None,
    actor_user_id: uuid.UUID | None = None,
    attempt_id: uuid.UUID | None = None,
) -> int:
    """Fetch a DS ``downloadAs`` / cache URL and write bytes to Canary file storage."""

    if attempt_id is not None and row.oo_save_attempt_id == attempt_id and row.oo_save_state == "confirmed":
        return int(row.version)
    expected_session_id = None
    if actor_user_id is not None:
        from app.desktop_edit_session import get_active_edit_session_for_file
        original_session = get_active_edit_session_for_file(db, row.id)
        expected_session_id = original_session.id if original_session is not None else None
    expected_version = row.version
    data = await _fetch_onlyoffice_download_bytes(browser_url, log_label=f"oo-persist file={row.id}")
    from app.upload_scanning import scan_bytes_async
    await scan_bytes_async(data)
    row = lock_document(db, row, expected_version=expected_version)

    # A revoked account/matter/session must win over a slow Document Server fetch.
    if actor_user_id is not None:
        from app.deps import require_case_access
        from app.desktop_edit_session import require_user_active_edit_session
        from app.models import User
        db.expire_all()
        actor = db.get(User, actor_user_id)
        if actor is None or not actor.is_active:
            raise HTTPException(status_code=403, detail="Document access has been revoked.")
        if case_id is not None:
            require_case_access(case_id, actor, db)
        session = require_user_active_edit_session(db, row.id, actor)
        if session.id != expected_session_id or (attempt_id is not None
                and session.document_key != row.oo_save_document_key):
            raise HTTPException(409, "The editor session changed during export. Retry from the current editor.")

    if attempt_id is not None and row.oo_save_attempt_id != attempt_id:
        raise HTTPException(409, "This save attempt has been superseded. Retry saving.")

    _validate_persist_magic(data, filename=row.original_filename)

    if Path(row.original_filename).suffix.lower() == ".pdf":
        data = fix_pdf_form_need_appearances(data)

    data = normalize_onlyoffice_persisted_docx_bytes(
        data,
        filename=row.original_filename,
        mime_type=row.mime_type,
    )
    data = finalize_stored_docx_bytes(
        data,
        filename=row.original_filename,
        mime_type=row.mime_type,
    )

    ensure_files_root()
    abs_path = (FILES_ROOT / row.storage_path).resolve()
    if not path_is_under_files_root(abs_path):
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Invalid storage path")

    from starlette.concurrency import run_in_threadpool
    await run_in_threadpool(stage_document_bytes, db, row, data, root=FILES_ROOT)

    row.version = (row.version or 1) + 1
    row.size_bytes = len(data)
    row.updated_at = datetime.now(timezone.utc)
    if attempt_id is not None:
        row.oo_save_state = "confirmed"
        row.oo_force_save_pending = False
    if case_id is not None:
        from app.quote_portal_service import supersede_pending_quote_deliveries

        supersede_pending_quote_deliveries(db, row.id)
    db.add(row)
    action, meta_extra = _oo_save_audit_action_meta(
        precedent_id=precedent_id,
        case_id=case_id,
        firm_letterhead_kind=firm_letterhead_kind,
    )
    log_event(
        db,
        actor_user_id=actor_user_id,
        action=action,
        entity_type="file",
        entity_id=str(row.id),
        meta={**meta_extra, "version": row.version, "size_bytes": len(data), "via": "downloadAs"},
    )
    db.commit()
    log.info(
        "oo-persist: saved file=%s version=%s size=%s",
        row.id,
        row.version,
        len(data),
    )
    return int(row.version)


def _encode_print_staging_jwt(*, sid: str) -> str:
    secret = _print_stage_secret_raw()
    if not secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="ONLYOFFICE JWT secret is not configured",
        )
    now = int(time.time())
    ttl = min(_PRINT_STAGING_TTL_SECONDS, 3600)
    return jwt.encode(
        {
            "purpose": _PRINT_JWT_PURPOSE,
            "sid": sid,
            "iat": now,
            "exp": now + ttl,
        },
        secret,
        algorithm=_PRINT_JWT_ALG,
    )


def _decode_print_staging_jwt(token: str) -> str:
    secret = _print_stage_secret_raw()
    if not secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="ONLYOFFICE JWT secret is not configured",
        )
    try:
        payload = jwt.decode(token, secret, algorithms=[_PRINT_JWT_ALG])
    except JWTError as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired print token",
        ) from e
    if payload.get("purpose") != _PRINT_JWT_PURPOSE:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid print token")
    sid = payload.get("sid")
    if not isinstance(sid, str) or not sid:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid print token")
    return sid


class PrintStageIn(BaseModel):
    browser_url: str = Field(..., min_length=8, max_length=8000)


@router.post("/print-stage")
async def onlyoffice_print_stage(
    body: PrintStageIn,
    user: User = Depends(get_current_user),
) -> dict[str, str]:
    fetch_url = _internal_fetch_url_from_browser(body.browser_url)
    data = await _fetch_oo_bytes(fetch_url, max_bytes=_PRINT_STAGING_MAX_BYTES)
    if not data.startswith(b"%PDF"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Response is not a PDF")

    sid = uuid.uuid4().hex
    exp = time.time() + _PRINT_STAGING_TTL_SECONDS
    owner = str(user.id)
    with _PRINT_STORE_LOCK:
        _gc_print_store_unlocked(time.time())
        reject = _print_store_accepts_unlocked(user_id=owner, new_bytes=len(data))
        if reject == "per_user_limit":
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many staged print PDFs for this user",
            )
        if reject == "aggregate_limit":
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Print staging memory budget exceeded",
            )
        _PRINT_STORE[sid] = (data, exp, owner)

    t = _encode_print_staging_jwt(sid=sid)
    return {"sid": sid, "t": t}


@router.get("/print-staged-pdf")
async def onlyoffice_print_staged_pdf(
    sid: str = Query(..., min_length=8, max_length=128),
    t: str = Query(..., min_length=10, max_length=4096),
) -> Response:
    jwt_sid = _decode_print_staging_jwt(t)
    if jwt_sid != sid:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="sid mismatch")
    with _PRINT_STORE_LOCK:
        entry = _PRINT_STORE.get(sid)
        if not entry:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Print session expired or not found")
        data, exp, _owner = entry
        if exp <= time.time():
            _PRINT_STORE.pop(sid, None)
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Print session expired")
    return Response(content=data, media_type="application/pdf")


def _callback_status_int(raw: object) -> int | None:
    """ONLYOFFICE sometimes sends numeric statuses as strings; coerce for reliable branching."""

    if raw is None or isinstance(raw, bool):
        return None
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


def _callback_download_url(payload: dict[str, Any]) -> str | None:
    u = payload.get("url")
    if isinstance(u, str):
        t = u.strip()
        return t or None
    return None


def _callback_resolve_file_row(
    db: Session,
    *,
    case_id: uuid.UUID | None,
    file_id: uuid.UUID | None,
    precedent_id: uuid.UUID | None,
    fee_scale_id: uuid.UUID | None = None,
    firm_letterhead_kind: str | None = None,
) -> DbFile | None:
    """Resolve the backing ``file`` row for a ONLYOFFICE callback (case file or precedent template)."""

    from app.firm_letterhead_onlyoffice import resolve_firm_letterhead_file_row

    if firm_letterhead_kind:
        return resolve_firm_letterhead_file_row(db, firm_letterhead_kind)
    if fee_scale_id is not None:
        scale = db.get(FeeScale, fee_scale_id)
        if not scale:
            return None
        return db.get(DbFile, scale.file_id)
    if precedent_id is not None:
        prec = db.get(Precedent, precedent_id)
        if not prec:
            return None
        return db.get(DbFile, prec.file_id)
    if case_id is None or file_id is None:
        return None
    row = db.get(DbFile, file_id)
    if not row or row.case_id != case_id:
        return None
    return row


def _oo_save_audit_action_meta(
    *,
    precedent_id: uuid.UUID | None,
    case_id: uuid.UUID | None,
    firm_letterhead_kind: str | None,
) -> tuple[str, dict[str, str]]:
    if firm_letterhead_kind in ("letterhead", "quote_letterhead"):
        return (
            f"firm_settings.{firm_letterhead_kind}_onlyoffice_save",
            {"firm_letterhead_kind": firm_letterhead_kind},
        )
    if precedent_id is not None:
        return "precedent.onlyoffice_save", {"precedent_id": str(precedent_id)}
    return "case.file.onlyoffice_save", {"case_id": str(case_id)}


def _truncate_doc_key_for_audit(key: str | None, *, n: int = 24) -> str | None:
    s = (key or "").strip()
    if not s:
        return None
    if len(s) <= n:
        return s
    return s[:n] + "…"


def _audit_oo_callback_persist_refused(
    db: Session,
    *,
    file_id: uuid.UUID,
    action: str,
    reason: str,
    callback_key: str | None,
    session_key: str | None = None,
    case_id: uuid.UUID | None = None,
    precedent_id: uuid.UUID | None = None,
    firm_letterhead_kind: str | None = None,
    commit: bool = True,
) -> None:
    """Record a security audit row when callback persist is refused (binding / session)."""
    meta: dict[str, Any] = {
        "reason": reason,
        "callback_key": _truncate_doc_key_for_audit(callback_key),
        "session_key": _truncate_doc_key_for_audit(session_key),
    }
    if case_id is not None:
        meta["case_id"] = str(case_id)
    if precedent_id is not None:
        meta["precedent_id"] = str(precedent_id)
    if firm_letterhead_kind:
        meta["firm_letterhead_kind"] = firm_letterhead_kind
    log_event(
        db,
        actor_user_id=None,
        action=action,
        entity_type="file",
        entity_id=str(file_id),
        meta=meta,
    )
    if commit:
        db.commit()


def _oo_refuse_force_save(
    db: Session,
    row: DbFile,
    *,
    precedent_id: uuid.UUID | None,
    case_id: uuid.UUID | None,
    firm_letterhead_kind: str | None = None,
    status_code: int,
    attempt_id: str | None = None,
) -> None:
    """A refused or content-free callback is not evidence of a persisted save."""
    row = lock_document(db, row)
    if attempt_id and str(row.oo_save_attempt_id) == attempt_id and row.oo_save_state != "confirmed":
        row.oo_force_save_pending = False
        row.oo_save_state = "failed"
    db.add(row)
    db.commit()


@router.post("/callback")
async def onlyoffice_callback(
    request: Request,
    case_id: uuid.UUID | None = Query(None),
    file_id: uuid.UUID | None = Query(None),
    precedent_id: uuid.UUID | None = Query(None),
    fee_scale_id: uuid.UUID | None = Query(None),
    firm_letterhead_kind: str | None = Query(None),
    db: Session = Depends(get_db),
) -> dict[str, int]:
    # ASGI receive must stay on its owning loop. The service reads the cached body.
    await request.body()
    return await run_document_io(
        _onlyoffice_callback, request=request, case_id=case_id, file_id=file_id,
        precedent_id=precedent_id, fee_scale_id=fee_scale_id,
        firm_letterhead_kind=firm_letterhead_kind, db=db,
    )


async def _onlyoffice_callback(
    request: Request,
    case_id: uuid.UUID | None = Query(None),
    file_id: uuid.UUID | None = Query(None),
    precedent_id: uuid.UUID | None = Query(None),
    fee_scale_id: uuid.UUID | None = Query(None),
    firm_letterhead_kind: str | None = Query(None),
    db: Session = Depends(get_db),
) -> dict[str, int]:
    if (
        precedent_id is None
        and fee_scale_id is None
        and firm_letterhead_kind is None
        and (case_id is None or file_id is None)
    ):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Missing case_id or file_id")

    raw = await request.body()
    try:
        body = json.loads(raw)
    except json.JSONDecodeError:
        body = raw.decode("utf-8", errors="replace").strip()

    payload = _decode_callback_payload(request, body)
    # When JWT_IN_BODY=true OO DS wraps the callback data under a nested "payload" key.
    if "payload" in payload and isinstance(payload["payload"], dict):
        payload = payload["payload"]
    st = _callback_status_int(payload.get("status"))
    download_url = _callback_download_url(payload)

    log.warning(
        "onlyoffice_callback: file_id=%s status=%s url=%s keys=%s",
        file_id, st, _safe_url_for_log(download_url), list(payload.keys()),
    )

    if st is None:
        log.warning("onlyoffice_callback: missing or non-numeric status - ignoring")
        return {"error": 0}

    # A correlated DS failure ends only that attempt, never a newer one.
    if st in (3, 7):
        row7 = _callback_resolve_file_row(
            db,
            case_id=case_id,
            file_id=file_id,
            precedent_id=precedent_id,
            fee_scale_id=fee_scale_id,
            firm_letterhead_kind=firm_letterhead_kind,
        )
        if row7 is not None:
            _oo_refuse_force_save(db, row7, precedent_id=precedent_id, case_id=case_id,
                firm_letterhead_kind=firm_letterhead_kind, status_code=st,
                attempt_id=str(payload.get("userdata") or ""))
        return {"error": 0}

    # 2 = document closed, must save; 4 = closed with no changes (some builds still send a url);
    # 6 = force-save while editing.
    if st in (2, 4, 6) and download_url:
        row = _callback_resolve_file_row(
            db,
            case_id=case_id,
            file_id=file_id,
            precedent_id=precedent_id,
            fee_scale_id=fee_scale_id,
            firm_letterhead_kind=firm_letterhead_kind,
        )
        if row is None:
            return {"error": 1}
        db.refresh(row)
        file_id = row.id
        callback_attempt = str(payload.get("userdata") or "")
        if callback_attempt:
            if callback_attempt != str(row.oo_save_attempt_id):
                return {"error": 0}  # stale callback; never change a newer attempt
            if row.oo_save_state == "confirmed":
                return {"error": 0}  # idempotent delivery

        # CL-18: never persist Document Server bytes without an active authorised edit session
        # bound to this callback's document key.
        from app.desktop_edit_session import (
            get_active_edit_session_for_file,
            session_matches_document_key,
            session_owner_still_authorized,
        )

        cb_key = str(payload.get("key") or "").strip()
        active_sess = get_active_edit_session_for_file(db, file_id)
        if active_sess is None:
            log.warning(
                "onlyoffice_callback: NO active session for file %s - refusing byte persist (pending=%s)",
                file_id,
                row.oo_force_save_pending,
            )
            _audit_oo_callback_persist_refused(
                db,
                file_id=file_id,
                action="onlyoffice_callback_no_session",
                reason="no_active_session",
                callback_key=cb_key or None,
                case_id=case_id,
                precedent_id=precedent_id,
                firm_letterhead_kind=firm_letterhead_kind,
                commit=not row.oo_force_save_pending,
            )
            if row.oo_force_save_pending:
                _oo_refuse_force_save(
                    db,
                    row,
                    precedent_id=precedent_id,
                    case_id=case_id,
                    firm_letterhead_kind=firm_letterhead_kind,
                    status_code=st,
                    attempt_id=str(payload.get("userdata") or ""),
                )
            return {"error": 0}

        if not session_matches_document_key(active_sess, cb_key):
            log.warning(
                "onlyoffice_callback: document key mismatch for file %s (callback=%r session=%r) - refusing persist",
                file_id,
                cb_key or None,
                getattr(active_sess, "document_key", None),
            )
            _audit_oo_callback_persist_refused(
                db,
                file_id=file_id,
                action="onlyoffice_callback_key_mismatch",
                reason="document_key_mismatch",
                callback_key=cb_key or None,
                session_key=getattr(active_sess, "document_key", None),
                case_id=case_id,
                precedent_id=precedent_id,
                firm_letterhead_kind=firm_letterhead_kind,
                commit=not row.oo_force_save_pending,
            )
            if row.oo_force_save_pending:
                _oo_refuse_force_save(
                    db,
                    row,
                    precedent_id=precedent_id,
                    case_id=case_id,
                    firm_letterhead_kind=firm_letterhead_kind,
                    status_code=st,
                    attempt_id=str(payload.get("userdata") or ""),
                )
            return {"error": 0}

        if session_owner_still_authorized(db, active_sess) is None:
            log.warning(
                "onlyoffice_callback: session owner no longer authorised for file %s - skipping save",
                file_id,
            )
            released_at = datetime.now(timezone.utc)
            active_sess.released_at = released_at
            db.add(active_sess)
            from app.file_edit_lock_service import approve_pending_lock_requests

            approve_pending_lock_requests(db, session_ids=[active_sess.id], now=released_at)
            if row.oo_force_save_pending:
                _oo_refuse_force_save(
                    db,
                    row,
                    precedent_id=precedent_id,
                    case_id=case_id,
                    firm_letterhead_kind=firm_letterhead_kind,
                    status_code=st,
                    attempt_id=str(payload.get("userdata") or ""),
                )
            else:
                db.commit()
            return {"error": 0}

        if not callback_attempt and row.oo_force_save_pending:
            return {"error": 0}  # native/autosave cannot acknowledge a host save

        log.warning(
            "onlyoffice_callback: active session+key ok, downloading for file %s key=%s",
            file_id,
            cb_key,
        )

        ensure_files_root()
        abs_path = (FILES_ROOT / row.storage_path).resolve()
        if not path_is_under_files_root(abs_path):
            log.error("Invalid storage path for file %s", file_id)
            return {"error": 1}

        fetch_url = _callback_fetch_url_or_reject(str(download_url))
        if not fetch_url:
            return {"error": 1}

        expected_version = row.version
        data = await _download_oo_document_bytes(fetch_url, max_bytes=_OO_PERSIST_MAX_BYTES)
        if data is None:
            return {"error": 1}

        row = lock_document(db, row, expected_version=expected_version)

        if callback_attempt and (callback_attempt != str(row.oo_save_attempt_id)
                                 or row.oo_save_state == "confirmed"):
            return {"error": 0}

        # Re-validate after the download - revoke / key change must win over in-flight fetches.
        db.refresh(active_sess)
        active_after = get_active_edit_session_for_file(db, file_id)
        if (
            active_after is None
            or active_after.id != active_sess.id
            or not session_matches_document_key(active_after, cb_key)
            or session_owner_still_authorized(db, active_after) is None
        ):
            log.warning(
                "onlyoffice_callback: session no longer valid after download for file %s - discarding bytes",
                file_id,
            )
            if row.oo_force_save_pending:
                _oo_refuse_force_save(
                    db,
                    row,
                    precedent_id=precedent_id,
                    case_id=case_id,
                    firm_letterhead_kind=firm_letterhead_kind,
                    status_code=st,
                    attempt_id=str(payload.get("userdata") or ""),
                )
            return {"error": 0}

        from app.upload_scanning import scan_bytes_async
        await scan_bytes_async(data)
        data = finalize_stored_docx_bytes(
            data,
            filename=row.original_filename,
            mime_type=row.mime_type,
        )

        try:
            _validate_persist_magic(data, filename=row.original_filename)
            from starlette.concurrency import run_in_threadpool
            await run_in_threadpool(stage_document_bytes, db, row, data, root=FILES_ROOT)
        except Exception:
            db.rollback()
            log.exception("onlyoffice_callback: staging bytes failed for file %s", file_id)
            return {"error": 1}

        row.version = (row.version or 1) + 1
        row.size_bytes = len(data)
        row.updated_at = datetime.now(timezone.utc)
        if callback_attempt and row.oo_save_document_key == cb_key:
            row.oo_save_state = "confirmed"
            row.oo_force_save_pending = False
        if case_id is not None:
            from app.quote_portal_service import supersede_pending_quote_deliveries

            supersede_pending_quote_deliveries(db, row.id)
        db.add(row)
        action, meta_extra = _oo_save_audit_action_meta(
            precedent_id=precedent_id,
            case_id=case_id,
            firm_letterhead_kind=firm_letterhead_kind,
        )
        log_event(
            db,
            actor_user_id=active_after.user_id,
            action=action,
            entity_type="file",
            entity_id=str(row.id),
            meta={**meta_extra, "version": row.version, "size_bytes": len(data)},
        )
        db.commit()
        return {"error": 0}

    # Force-save with no edits: DS may omit ``url`` (status 4 is “closed, no changes”; some builds also omit url on 2/6).
    if st in (2, 4, 6) and not download_url:
        row = _callback_resolve_file_row(
            db,
            case_id=case_id,
            file_id=file_id,
            precedent_id=precedent_id,
            fee_scale_id=fee_scale_id,
            firm_letterhead_kind=firm_letterhead_kind,
        )
        if row is None:
            return {"error": 1}
        db.refresh(row)
        if (not row.oo_force_save_pending
                or str(payload.get("userdata") or "") != str(row.oo_save_attempt_id)):
            return {"error": 0}
        from app.desktop_edit_session import get_active_edit_session_for_file

        active_sess = get_active_edit_session_for_file(db, row.id)
        if active_sess is None:
            log.warning(
                "onlyoffice_callback: force-save pending but no session row for file %s - save not confirmed",
                row.id,
            )
        _oo_refuse_force_save(
            db,
            row,
            precedent_id=precedent_id,
            case_id=case_id,
            firm_letterhead_kind=firm_letterhead_kind,
            status_code=st,
            attempt_id=str(payload.get("userdata") or ""),
        )
        return {"error": 0}

    # 1 = editing; 3 = save error; 4 = closed with no changes (handled above when pending); etc.
    return {"error": 0}


@router.post("/view-callback")
def onlyoffice_view_callback() -> dict[str, int]:
    """Read-only opens do not persist. Tell Document Server the callback was accepted."""
    return {"error": 0}


@router.api_route("/view/{token}/{filename}", methods=["GET", "HEAD"], response_model=None)
def onlyoffice_view_file(token: str, filename: str, db: Session = Depends(get_db)) -> Response:
    import jwt as pyjwt
    from urllib.parse import unquote

    from app.docx_util import ensure_docx_proofing_language_en_gb_bytes
    from app.file_storage import FILES_ROOT, ensure_files_root, path_is_under_files_root
    from app.models import File as DbFile

    secret = (os.getenv("ONLYOFFICE_JWT_SECRET") or "").strip()
    try:
        payload = pyjwt.decode(token, secret, algorithms=["HS256"])
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found") from exc
    if payload.get("purpose") != "oo-view":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    try:
        file_id = uuid.UUID(str(payload.get("file_id")))
        case_id = uuid.UUID(str(payload.get("case_id")))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found") from exc
    row = db.get(DbFile, file_id)
    if row is None or row.case_id != case_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    if Path(unquote(filename)).name != Path(row.original_filename).name:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    ensure_files_root()
    abs_path = (FILES_ROOT / row.storage_path).resolve()
    if not path_is_under_files_root(abs_path) or not abs_path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    data = abs_path.read_bytes()
    media = row.mime_type or "application/octet-stream"
    if media.split(";", 1)[0].strip() == "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
        data = ensure_docx_proofing_language_en_gb_bytes(data)
    return Response(
        content=data,
        media_type=media,
        headers={"Cache-Control": "private, no-store", "Content-Disposition": "inline"},
    )
