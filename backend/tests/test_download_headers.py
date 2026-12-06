"""Download Content-Disposition header encoding."""

from __future__ import annotations

from starlette.responses import StreamingResponse
from io import BytesIO

from app.download_headers import (
    attachment_content_disposition_headers,
    content_disposition_headers,
)


def test_attachment_headers_replace_dashes_with_hyphens() -> None:
    headers = attachment_content_disposition_headers("Client account reconcile report \u2014 2026\u201306.docx")
    response = StreamingResponse(BytesIO(b"x"), headers=headers)
    # Must not raise when Starlette encodes headers for ASGI.
    encoded = list(response.raw_headers)
    disp = next(v.decode("latin-1") for k, v in encoded if k.decode("latin-1").lower() == "content-disposition")
    assert disp == 'attachment; filename="Client account reconcile report - 2026-06.docx"'


def test_inline_headers_replace_dashes_with_hyphens() -> None:
    headers = content_disposition_headers("Agreement \u2014 to sign.pdf", disposition="inline")
    response = StreamingResponse(BytesIO(b"%PDF"), media_type="application/pdf", headers=headers)
    encoded = list(response.raw_headers)
    disp = next(v.decode("latin-1") for k, v in encoded if k.decode("latin-1").lower() == "content-disposition")
    assert disp == 'inline; filename="Agreement - to sign.pdf"'

import pytest
from urllib.parse import unquote

@pytest.mark.parametrize('name',['evil"; x="value.pdf','bad\r\nX-Evil: injected.pdf','bad\x00\x1f\x7f\x85.pdf','../path\\name.pdf','你好"\r\n.pdf','\r\n','line\u2028break\u2029.pdf'])
@pytest.mark.parametrize('kind',['inline','attachment'])
def test_download_names_cannot_break_header_syntax(name,kind):
    value=content_disposition_headers(name,disposition=kind)['Content-Disposition']
    assert not any(ord(c)<32 or 127<=ord(c)<=159 for c in value)
    assert value.count('"')==2
    fallback=value.split('filename="',1)[1].split('"',1)[0]
    assert fallback and '\\' not in fallback and '/' not in fallback
    if "filename*=UTF-8''" in value:
        decoded=unquote(value.split("filename*=UTF-8''",1)[1])
        assert '"' not in decoded and '\r' not in decoded and '\n' not in decoded
    StreamingResponse(BytesIO(b'%PDF-synthetic'),headers={'Content-Disposition':value})
