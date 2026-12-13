"""Optional signatures must not leak merge codes into generated client documents."""
import io
import uuid
from types import SimpleNamespace

import pytest
from docx import Document
from docx.oxml.ns import qn

from app import compose_merge, compose_quote
from app.docx_util import inject_merge_code_images
from app.models import File, Precedent, PrecedentKind
from app.precedent_constants import BLANK_LETTER_PRECEDENT_REFERENCE
from app.schemas import ComposeOfficeDocumentIn, ComposeQuoteIn, ComposeQuoteLineIn
from tests.test_signature_merge import _TINY_PNG

CODE = '[FEE_EARNER_SIGNATURE]'


def template():
    doc = Document()
    doc.add_paragraph('Dear client,')
    paragraph = doc.add_paragraph()
    paragraph.add_run('[FEE_EARNER_')
    paragraph.add_run('SIGNATURE]\xa0')
    doc.add_paragraph('Fee Earner Name')
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def assert_signature(raw, present):
    doc = Document(io.BytesIO(raw))
    assert CODE not in '\n'.join(p.text for p in doc.paragraphs)
    assert 'Fee Earner Name' in [p.text for p in doc.paragraphs]
    assert len(doc.inline_shapes) == int(present)
    if present:
        assert doc.inline_shapes[0].width.inches == pytest.approx(1.5)


@pytest.mark.parametrize('present', [False, True])
def test_letter_compose_resolves_optional_signature(tmp_path, monkeypatch, present):
    path = tmp_path / 'letter.docx'
    path.write_bytes(template())
    image = tmp_path / 'signature.png'
    image.write_bytes(_TINY_PNG)
    file_id, precedent_id = uuid.uuid4(), uuid.uuid4()
    precedent = SimpleNamespace(id=precedent_id, file_id=file_id, kind=PrecedentKind.letter,
                                reference=BLANK_LETTER_PRECEDENT_REFERENCE)
    file = SimpleNamespace(storage_path=path.name, mime_type=None)
    db = SimpleNamespace(
        get=lambda model, key: precedent if model is Precedent else file if model is File else None,
        execute=lambda *args: SimpleNamespace(scalar_one_or_none=lambda: None),
    )
    monkeypatch.setattr(compose_merge, 'FILES_ROOT', tmp_path)
    monkeypatch.setattr(compose_merge, 'path_is_under_files_root', lambda p: p.parent == tmp_path)
    monkeypatch.setattr(compose_merge, 'case_support_users', lambda *a: [])
    monkeypatch.setattr(compose_merge, 'property_merge_fields', lambda *a: {})
    monkeypatch.setattr(compose_merge, 'fee_earner_signature_for_merge',
                        lambda *a: (image, 1.5) if present else None)
    out, _ = compose_merge.merge_compose_docx_bytes(db, uuid.uuid4(), ComposeOfficeDocumentIn(
        original_filename='letter.docx', precedent_id=precedent_id, compose_office_role='letter',
        precedent_merge_all_clients=True))
    assert_signature(out, present)


@pytest.mark.parametrize('present', [False, True])
def test_quote_compose_resolves_optional_signature(tmp_path, monkeypatch, present):
    image = tmp_path / 'signature.png'
    image.write_bytes(_TINY_PNG)
    monkeypatch.setattr(compose_quote, '_build_merge_fields_for_quote', lambda *a: (None, {}, None))
    monkeypatch.setattr(compose_quote, '_load_quote_template_bytes', lambda *a: template())
    monkeypatch.setattr(compose_quote, 'fee_earner_signature_for_merge',
                        lambda *a: (image, 1.5) if present else None)
    out, _ = compose_quote.merge_compose_quote_docx_bytes(None, uuid.uuid4(), ComposeQuoteIn(
        original_filename='quote.docx',
        quote_lines=[ComposeQuoteLineIn(name='Legal work', line_kind='item', amount_pence=10000)]))
    assert_signature(out, present)


def test_absent_image_clears_headers_footers_and_keeps_table_cell_valid():
    doc = Document()
    doc.sections[0].header.paragraphs[0].text = CODE
    doc.sections[0].footer.paragraphs[0].text = CODE
    doc.add_table(rows=1, cols=1).cell(0, 0).text = CODE
    buf = io.BytesIO()
    doc.save(buf)
    merged = Document(io.BytesIO(inject_merge_code_images(buf.getvalue(), {CODE: None})))
    assert merged.sections[0].header.paragraphs[0].text == ''
    assert merged.sections[0].footer.paragraphs[0].text == ''
    cell = merged.tables[0].cell(0, 0)
    assert cell.text == ''
    assert cell._tc[-1].tag == qn('w:p')
