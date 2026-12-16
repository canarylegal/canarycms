"""Digital quote letterhead overlay on fee-scale quote compose."""

import io
import zipfile
from types import SimpleNamespace

from tests.document_fixture_helpers import document_compose_fixture
from lxml import etree

from app.compose_merge import apply_quote_digital_letterhead_from_settings
from app.compose_quote import merge_compose_quote_docx_bytes
from app.models import LetterheadStyle
from app.schemas import ComposeQuoteIn, ComposeQuoteLineIn


def _has_header_media(docx_bytes: bytes) -> bool:
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as z:
        return any(n.startswith("word/media/") for n in z.namelist())



def test_apply_quote_digital_letterhead_skips_when_preprinted() -> None:
    firm = SimpleNamespace(
        quote_letterhead_style=LetterheadStyle.preprinted,
        quote_letterhead_file_id=None,
    )
    out, lh_bytes = apply_quote_digital_letterhead_from_settings(None, firm_row=firm, src_bytes=b"plain")  # type: ignore[arg-type]
    assert out == b"plain"
    assert lh_bytes is None


def test_compose_quote_applies_digital_letterhead_when_configured(db, document_compose_fixture) -> None:
    case = document_compose_fixture.case

    body = ComposeQuoteIn(
        original_filename="Quote - Test.docx",
        folder="",
        quote_lines=[
            ComposeQuoteLineIn(name="Fee", line_kind="item", amount_pence=10000, is_bold=False),
        ],
    )
    out, _mime = merge_compose_quote_docx_bytes(db, case.id, body)
    assert _has_header_media(out), "quote compose should copy letterhead header media when digital mode is on"
    # Demo quote letterheads may prepend a body masthead with merge codes;
    # those must be filled after the letterhead overlay (not left as literal [CASE_REF] etc.).
    # DOCX is a compressed ZIP: inspect actual XML text, not compressed bytes.
    with zipfile.ZipFile(io.BytesIO(out)) as package:
        text = '\n'.join(
            ''.join(etree.fromstring(package.read(name)).itertext())
            for name in package.namelist() if name.startswith('word/') and name.endswith('.xml')
        )
    assert 'Synthetic letterhead' in text
    assert "[ORG_AND_ADDRESS_BLOCK]" not in text
    assert "[DATE]" not in text
    assert "[MATTER_DESCRIPTION]" not in text
    assert "[CASE_REF]" not in text
    if case.case_number:
        assert str(case.case_number) in text


def test_no_fee_scale_quote_keeps_digital_letterhead_without_empty_fee_table(db, document_compose_fixture):
    from docx import Document

    body = ComposeQuoteIn(original_filename="Letterhead only.docx", quote_lines=[])
    out, _mime = merge_compose_quote_docx_bytes(db, document_compose_fixture.case.id, body)
    doc = Document(io.BytesIO(out))
    assert _has_header_media(out)
    assert "Synthetic letterhead" in doc.sections[0].header.paragraphs[0].text
    assert not any(
        [c.text.strip() for c in table.rows[0].cells] in
        (["Description", "Amount"], ["Description", "Amount", "VAT"])
        for table in doc.tables if table.rows
    )
