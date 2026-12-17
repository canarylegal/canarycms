"""Pagination regressions for stored quote templates and final letterhead content."""
import io
from types import SimpleNamespace

import pytest
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

from app.docx_util.quote_table import apply_quote_pagination


def serialize(doc):
    stream = io.BytesIO()
    doc.save(stream)
    return stream.getvalue()


def quote_document(columns=3):
    doc = Document()
    doc.add_paragraph("Quote introduction")
    table = doc.add_table(rows=4, cols=columns)
    for cell, text in zip(table.rows[0].cells, ["Description", "Amount", "VAT"]):
        cell.text = text
    for index, row in enumerate(table.rows[1:], 1):
        row.cells[0].text = f"Service {index}: " + "Long description " * 20
        row.cells[1].text = "£100.00"
        if columns == 3:
            row.cells[2].text = "£20.00"
    doc.add_paragraph("Yours faithfully")
    doc.add_paragraph("")
    doc.add_paragraph("QA Fee Earner")
    doc.add_paragraph("Firm name")
    return doc


@pytest.mark.parametrize("columns", [2, 3])
def test_fee_rows_cannot_split_and_only_heading_repeats(columns):
    doc = quote_document(columns)
    unrelated = doc.add_table(rows=1, cols=3)
    unrelated.cell(0, 0).text = "Contact information"
    # Stored templates may explicitly disable the properties we need to enable.
    for tag in ["w:cantSplit", "w:tblHeader"]:
        prop = OxmlElement(tag)
        prop.set(qn("w:val"), "0")
        doc.tables[0].rows[0]._tr.get_or_add_trPr().append(prop)
    raw = apply_quote_pagination(serialize(doc), fee_earner_name="QA Fee Earner")
    # Reapplying must not accumulate duplicate properties.
    result = Document(io.BytesIO(apply_quote_pagination(raw, fee_earner_name="QA Fee Earner")))
    for index, row in enumerate(result.tables[0].rows):
        flags = row._tr.xpath("./w:trPr/w:cantSplit")
        assert len(flags) == 1 and flags[0].get(qn("w:val")) == "1"
        headings = row._tr.xpath("./w:trPr/w:tblHeader")
        assert len(headings) == (1 if index == 0 else 0)
        if headings:
            assert headings[0].get(qn("w:val")) == "1"
        # Fees can paginate between rows; do not keep the whole table together.
        assert all(p.paragraph_format.keep_with_next is None for c in row.cells for p in c.paragraphs)
    assert not result.tables[1].rows[0]._tr.xpath("./w:trPr/w:cantSplit | ./w:trPr/w:tblHeader")
    assert [c.text for row in result.tables[0].rows for c in row.cells] == [c.text for row in doc.tables[0].rows for c in row.cells]


@pytest.mark.parametrize("closing", ["Yours faithfully", "Yours sincerely,"])
def test_closing_blank_and_signature_paragraphs_stay_with_name(closing):
    doc = quote_document()
    doc.paragraphs[1].text = closing
    # A drawing-only paragraph has empty text, just like an empty spacer.
    drawing = OxmlElement("w:drawing")
    doc.paragraphs[2].add_run()._r.append(drawing)
    result = Document(io.BytesIO(apply_quote_pagination(serialize(doc), fee_earner_name="QA Fee Earner")))
    assert [p.text for p in result.paragraphs] == [p.text for p in doc.paragraphs]
    assert result.paragraphs[0].paragraph_format.keep_with_next is None
    assert all(p.paragraph_format.keep_with_next is True for p in result.paragraphs[1:3])
    assert all(p.paragraph_format.keep_together is True for p in result.paragraphs[1:4])
    assert result.paragraphs[3].paragraph_format.keep_with_next is None
    assert result.paragraphs[4].paragraph_format.keep_with_next is None
    assert len(result.paragraphs[2]._p.xpath(".//w:drawing")) == 1


@pytest.mark.parametrize("boundary", ["table", "section", "missing-name"])
def test_closing_does_not_chain_across_unrelated_content(boundary):
    doc = Document()
    doc.add_paragraph("Yours faithfully")
    if boundary == "table":
        doc.add_table(rows=1, cols=1)
    elif boundary == "section":
        doc.add_section()
    doc.add_paragraph("QA Fee Earner" if boundary != "missing-name" else "Terms and conditions")
    result = Document(io.BytesIO(apply_quote_pagination(serialize(doc), fee_earner_name="QA Fee Earner")))
    assert all(p.paragraph_format.keep_with_next is None for p in result.paragraphs)


def test_closing_is_kept_without_a_fee_table():
    doc = quote_document()
    doc.element.body.remove(doc.tables[0]._tbl)
    result = Document(io.BytesIO(apply_quote_pagination(serialize(doc), fee_earner_name="QA Fee Earner")))
    assert not result.tables
    assert result.paragraphs[1].paragraph_format.keep_with_next is True
    assert result.paragraphs[2].paragraph_format.keep_with_next is True


def test_compose_applies_pagination_after_final_letterhead(monkeypatch):
    import app.compose_quote as compose
    from app.schemas import ComposeQuoteIn

    monkeypatch.setattr(compose, "_build_merge_fields_for_quote", lambda *a: (
        SimpleNamespace(fee_earner_user_id=None), {"[FEE_EARNER]": "QA Fee Earner"}, None,
    ))
    monkeypatch.setattr(compose, "resolve_compose_quote_lines", lambda *a: [])
    monkeypatch.setattr(compose, "_load_quote_template_bytes", lambda *a: serialize(Document()))
    monkeypatch.setattr(compose, "fee_earner_signature_for_merge", lambda *a: None)
    monkeypatch.setattr(compose, "apply_quote_digital_letterhead_from_settings", lambda *a, **kw: (kw["src_bytes"], None))
    # A final letterhead supplies its own table/closing, after early presentation styling.
    monkeypatch.setattr(compose, "finalize_digital_letterhead_docx", lambda *a: serialize(quote_document()))
    raw, _ = compose.merge_compose_quote_docx_bytes(None, None, ComposeQuoteIn(original_filename="Quote.docx"))
    result = Document(io.BytesIO(raw))
    assert result.tables[0].rows[0]._tr.xpath("./w:trPr/w:tblHeader")
    assert all(row._tr.xpath("./w:trPr/w:cantSplit") for row in result.tables[0].rows)
    assert all(p.paragraph_format.keep_with_next is True for p in result.paragraphs[1:3])
