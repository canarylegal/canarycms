"""
Capability download for ONLYOFFICE Document Server.

Auth is an unguessable token in the path (use HTTPS in production). Document Server
loads ``document.url`` with GET or HEAD. Saves go through the ONLYOFFICE callback,
not a write to this URL.
"""

from __future__ import annotations

import logging
import mimetypes
from datetime import datetime, timezone
from email.utils import format_datetime
from pathlib import Path
from urllib.parse import unquote

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.docx_util import ensure_docx_proofing_language_en_gb_bytes
from app.file_storage import FILES_ROOT, ensure_files_root, path_is_under_files_root
from app.models import File as DbFile, FileEditSession

router = APIRouter(prefix="/webdav", tags=["documents"])
log = logging.getLogger(__name__)

_ALLOW = "OPTIONS, GET, HEAD"


def _etag_for_file(frow: DbFile) -> str:
    return f'"{frow.version}-{frow.size_bytes}-{frow.id.hex[:12]}"'


def _redact_webdav_path(path: str) -> str:
    """Strip the capability token from document-download paths before logging."""
    parts = (path or "").split("/")
    try:
        idx = parts.index("sessions")
    except ValueError:
        return path or ""
    if idx + 1 < len(parts) and parts[idx + 1]:
        parts[idx + 1] = "<redacted>"
    return "/".join(parts)


def _http_range_interval(range_header: str | None, total_len: int) -> tuple[int, int] | None | str:
    """Parse a single ``Range: bytes=…`` value.

    Returns:
        ``None`` - send full body (200).
        ``(start, end)`` inclusive - partial content (206).
        ``"416"`` - unsatisfiable range.
    """
    if not range_header:
        return None
    rh = range_header.strip()
    if not rh.lower().startswith("bytes="):
        return None
    spec = rh[6:].strip().split(",", 1)[0].strip()
    if "-" not in spec:
        return None
    left, _, right = spec.partition("-")
    try:
        if left == "":
            if right == "":
                return None
            suffix_len = int(right)
            if suffix_len <= 0 or total_len == 0:
                return "416"
            start = max(0, total_len - suffix_len)
            end = total_len - 1
        else:
            start = int(left)
            end = int(right) if right != "" else total_len - 1
    except ValueError:
        return None

    if total_len == 0:
        return "416"
    if start >= total_len:
        return "416"
    end = min(end, total_len - 1)
    if start > end:
        return "416"
    return (start, end)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _load_session(db: Session, token: str) -> tuple[FileEditSession, DbFile] | None:
    row = db.execute(select(FileEditSession).where(FileEditSession.token == token)).scalar_one_or_none()
    if row is None:
        return None
    if row.released_at is not None or _as_utc(row.expires_at) <= _now():
        return None
    f = db.get(DbFile, row.file_id)
    if f is None:
        return None
    from app.desktop_edit_session import session_owner_still_authorized

    if session_owner_still_authorized(db, row) is None:
        # CL-07: revoke capability when the owner is disabled or lost matter access.
        released_at = _now()
        row.released_at = released_at
        db.add(row)
        from app.file_edit_lock_service import approve_pending_lock_requests

        approve_pending_lock_requests(db, session_ids=[row.id], now=released_at)
        db.commit()
        return None
    return row, f


def _expected_filename(file_row: DbFile) -> str:
    return Path(file_row.original_filename).name


def _session_path_matches_filename(path_decoded: str, file_row: DbFile) -> bool:
    """Path segment must name this file; allow case-insensitive match (e.g. .DOC vs .doc)."""
    expected = _expected_filename(file_row)
    if path_decoded == expected:
        return True
    return path_decoded.lower() == expected.lower()


# Uploads often store application/octet-stream. Map extensions Document Server accepts
# to canonical MIME types so the download is recognised as an Office file.
_WEBDAV_CANONICAL_MIME_BY_SUFFIX: dict[str, str] = {
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".dot": "application/msword",
    ".dotx": "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
    ".odt": "application/vnd.oasis.opendocument.text",
    ".rtf": "application/rtf",
    ".txt": "text/plain; charset=utf-8",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
    ".xlsb": "application/vnd.ms-excel.sheet.binary.macroEnabled.12",
    ".ods": "application/vnd.oasis.opendocument.spreadsheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".pps": "application/vnd.ms-powerpoint",
    ".ppsx": "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
    ".odp": "application/vnd.oasis.opendocument.presentation",
    ".pdf": "application/pdf",
}


def _effective_webdav_media_type(frow: DbFile) -> str:
    """Content-Type for GET/HEAD so Document Server accepts the file."""
    name = _expected_filename(frow)
    ext = Path(name).suffix.lower()
    stored = (frow.mime_type or "").strip()
    base = stored.split(";", 1)[0].strip().lower()

    generic = base in ("application/octet-stream", "binary/octet-stream", "application/x-download", "")
    # DOCX/XLSX/PPTX are ZIP; browsers sometimes label Office uploads this way.
    suspicious = base in ("text/plain", "application/zip", "application/x-zip-compressed")

    guessed, _ = mimetypes.guess_type(name)

    if ext in _WEBDAV_CANONICAL_MIME_BY_SUFFIX and (generic or suspicious):
        chosen = _WEBDAV_CANONICAL_MIME_BY_SUFFIX[ext]
        if chosen != stored:
            log.debug(
                "document download using canonical Content-Type %s for %s (stored=%s)",
                chosen,
                name,
                stored or "-",
            )
        return chosen

    if generic and guessed and guessed != "application/octet-stream":
        return guessed

    if generic and ext in _WEBDAV_CANONICAL_MIME_BY_SUFFIX:
        return _WEBDAV_CANONICAL_MIME_BY_SUFFIX[ext]

    return stored or guessed or "application/octet-stream"


@router.api_route("/sessions/{token}", methods=["OPTIONS"], response_model=None)
@router.api_route("/sessions/{token}/", methods=["OPTIONS"], response_model=None)
def webdav_session_options(token: str) -> Response:
    return Response(status_code=200, headers={"Allow": _ALLOW})


@router.api_route("/sessions/{token}/{filename}", methods=["OPTIONS"], response_model=None)
def webdav_file_options(token: str, filename: str) -> Response:
    return Response(status_code=200, headers={"Allow": _ALLOW})


@router.api_route("/sessions/{token}/{filename}", methods=["GET", "HEAD"], response_model=None)
def webdav_get_file(
    request: Request,
    token: str,
    filename: str,
    db: Session = Depends(get_db),
) -> Response:
    loaded = _load_session(db, token)
    if not loaded:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    _sess, frow = loaded
    decoded = unquote(filename)
    if not _session_path_matches_filename(decoded, frow):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    ensure_files_root()
    abs_path = (FILES_ROOT / frow.storage_path).resolve()
    if not path_is_under_files_root(abs_path) or not abs_path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found")
    data = abs_path.read_bytes()
    media_type = _effective_webdav_media_type(frow)
    if (
        media_type.split(";", 1)[0].strip()
        == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ):
        data = ensure_docx_proofing_language_en_gb_bytes(data)
    total_len = len(data)
    last_mod = frow.updated_at or frow.created_at
    if last_mod is not None:
        # Python 3.12 format_datetime(usegmt=True) requires tzinfo == datetime.timezone.utc exactly.
        # psycopg3 returns ZoneInfo('Etc/UTC') which has utcoffset()==0 but fails that check.
        last_mod = last_mod.replace(tzinfo=timezone.utc) if last_mod.tzinfo is None else last_mod.astimezone(timezone.utc)
    last_mod_hdr = format_datetime(last_mod, usegmt=True) if last_mod else None
    etag = _etag_for_file(frow)

    range_hdr = request.headers.get("range")
    interval = _http_range_interval(range_hdr, total_len)
    # If-Range mismatch → ignore Range and send full representation (RFC 7233).
    if_range = (request.headers.get("if-range") or "").strip()
    if if_range and interval is not None:
        ir = if_range[2:].strip() if if_range.upper().startswith("W/") else if_range
        et = etag[2:].strip() if etag.upper().startswith("W/") else etag
        if ir.strip('"') != et.strip('"'):
            interval = None

    base_headers: dict[str, str] = {
        "Accept-Ranges": "bytes",
        "ETag": etag,
        # Token-in-path capability URL - forbid shared caches so revoke cannot leave GET 200 (CL-07).
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
        "Pragma": "no-cache",
    }
    if last_mod_hdr:
        base_headers["Last-Modified"] = last_mod_hdr

    if interval == "416":
        base_headers["Content-Range"] = f"bytes */{total_len}"
        log.info(
            "document download %s file_id=%s 416 range=%r total=%s",
            request.method,
            frow.id,
            range_hdr,
            total_len,
        )
        return Response(status_code=416, media_type=media_type, headers=base_headers)

    if interval is None:
        body = data
        status_code = 200
    else:
        start, end = interval
        body = data[start : end + 1]
        status_code = 206
        base_headers["Content-Range"] = f"bytes {start}-{end}/{total_len}"

    base_headers["Content-Length"] = str(len(body))

    ua = (request.headers.get("user-agent") or "")[:120]
    log.info(
        "document download %s file_id=%s status=%s bytes=%s/%s range=%r ua=%s",
        request.method,
        frow.id,
        status_code,
        len(body),
        total_len,
        range_hdr,
        ua or "-",
    )

    if request.method == "HEAD":
        return Response(status_code=status_code, media_type=media_type, headers=base_headers)

    return Response(content=body, status_code=status_code, media_type=media_type, headers=base_headers)
