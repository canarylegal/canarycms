"""Blank letters resolve merge fields even without a selected recipient."""
import io
import re
from datetime import date

import pytest
from docx import Document

from app.compose_merge import merge_compose_docx_bytes
from app.models import CaseContact, ContactType, File
from app.precedent_constants import BLANK_LETTER_PRECEDENT_REFERENCE
from app.schemas import ComposeOfficeDocumentIn
from tests.document_fixture_helpers import document_compose_fixture


@pytest.mark.parametrize("role", ["letter", None])
@pytest.mark.parametrize("select_contact", [False, True])
def test_blank_letter_merges_with_optional_contact(db, document_compose_fixture, tmp_path, role, select_contact):
    fixture = document_compose_fixture
    contact = CaseContact(case_id=fixture.case.id, type=ContactType.person,
                          name="Alex Recipient", first_name="Alex", last_name="Recipient",
                          matter_contact_type="Client", address_line1="42 Recipient Street")
    db.add(contact)
    db.flush()
    fixture.firm.trading_name = "Synthetic letter firm"
    db.flush()
    precedent = fixture.precedents[BLANK_LETTER_PRECEDENT_REFERENCE]
    asset = db.get(File, precedent.file_id)
    path = tmp_path / asset.storage_path
    template = Document(path)
    template.add_paragraph("[CONTACT_NAME] [CONTACT_ADDRESS_BLOCK]")
    template.add_paragraph("[FEE_EARNER]")
    template.add_paragraph("[FEE_EARNER_SIGNATURE]")
    template.sections[0].header.paragraphs[0].text = "[FIRM_TRADING_NAME]"
    template.sections[0].footer.paragraphs[0].text = "Reference [CASE_REF]"
    template.save(path)

    raw, _ = merge_compose_docx_bytes(db, fixture.case.id, ComposeOfficeDocumentIn(
        original_filename="Letter - blank.docx", compose_office_role=role,
        precedent_id=None, case_contact_id=contact.id if select_contact else None,
        global_contact_id=None, precedent_merge_all_clients=False,
    ))
    result = Document(io.BytesIO(raw))
    text = "\n".join(p.text for p in result.paragraphs)
    header = "\n".join(p.text for p in result.sections[0].header.paragraphs)
    footer = "\n".join(p.text for p in result.sections[0].footer.paragraphs)
    assert not re.search(r"\[[A-Z][A-Z0-9_]*\]", text + header + footer)
    assert fixture.case.case_number in text
    assert fixture.case.case_number in footer
    assert date.today().strftime("%d/%m/%Y") in text
    assert "Test User" in text
    assert fixture.firm.trading_name in header
    assert ("Alex Recipient" in text) == select_contact
    assert ("42 Recipient Street" in text) == select_contact
