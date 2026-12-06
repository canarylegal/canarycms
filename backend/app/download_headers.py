"""HTTP Content-Disposition helpers for file downloads."""

from __future__ import annotations

from urllib.parse import quote


def _latin1_safe_filename(filename: str) -> str:
    """Fallback filename for legacy ``filename=`` (must be Latin-1 encodable)."""
    try:
        filename.encode("latin-1")
        return filename
    except UnicodeEncodeError:
        return filename.encode("ascii", "replace").decode("ascii").replace("?", "_")


def content_disposition_headers(filename: str, *, disposition: str = "attachment") -> dict[str, str]:
    """Build Content-Disposition headers that stay Latin-1 safe for Starlette/ASGI.

    Em dashes and en dashes become hyphens, so the downloaded name does not keep
    them. RFC 5987 ``filename*=`` is used only for other characters outside Latin-1.
    """
    kind = (disposition or "attachment").strip().lower()
    if kind not in ("attachment", "inline"):
        kind = "attachment"
    # Sanitize both the quoted fallback and the RFC 5987 value before encoding.
    filename = "".join(c for c in (filename or "") if not (ord(c) < 32 or 127 <= ord(c) <= 159 or c in "\u2028\u2029"))
    filename = filename.replace('"', "'").replace("\\", "_").replace("/", "_").strip() or "download"
    filename = filename.replace("\u2014", "-").replace("\u2013", "-")
    fallback = _latin1_safe_filename(filename)
    if fallback == filename:
        return {"Content-Disposition": f'{kind}; filename="{fallback}"'}
    encoded = quote(filename, safe="")
    return {
        "Content-Disposition": (
            f'{kind}; filename="{fallback}"; filename*=UTF-8\'\'{encoded}'
        )
    }


def attachment_content_disposition_headers(filename: str) -> dict[str, str]:
    """Build attachment headers that support Unicode display names in modern browsers."""
    return content_disposition_headers(filename, disposition="attachment")
