import io
import shutil
import subprocess
from datetime import datetime, timezone

import pikepdf
import pytest

from app.canary_sign_certificate import (
    CONSENT_VERSION,
    CertificateEvent,
    CertificateSigner,
    build_audit_certificate_pdf,
)


AT = datetime(2026, 12, 4, 17, 26, 19, tzinfo=timezone.utc)
REFERENCE = "00000000-0000-4000-8000-000000000001"


def _sample(count):
    signers = [
        CertificateSigner(f"Signer {n:02} - Ana María <Jones> & Dvořák", AT)
        for n in range(1, count + 1)
    ]
    signers[0] = CertificateSigner(signers[0].name, AT, "signing invitation", CONSENT_VERSION)
    events = [CertificateEvent(AT, f"Signed by {signer.name}") for signer in signers]
    return build_audit_certificate_pdf(
        subject="Authority to proceed <review> & " + "LongTitle" * 51,
        matter_label="Synthetic purchase",
        completed_at=AT,
        signers=signers,
        events=events,
        request_id=REFERENCE,
        signed_filename="Authority (signed).pdf",
        signed_sha256="0123456789abcdef" * 4,
        firm_name="Test & Example Solicitors",
    )


@pytest.mark.parametrize("count", [1, 8, 20])
def test_certificate_embeds_searchable_fonts_and_paginates(count):
    raw = _sample(count)
    with pikepdf.open(io.BytesIO(raw)) as pdf:
        pages = len(pdf.pages)
        assert pages >= (2 if count == 20 else 1)
        for page in pdf.pages:
            assert any(
                font.get("/ToUnicode") is not None
                and font.get("/FontDescriptor").get("/FontFile2") is not None
                for _, font in page.Resources.Font.items()
            )
    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        return
    text = subprocess.run([pdftotext, "-", "-"], input=raw, check=True, capture_output=True).stdout.decode()
    for n in range(1, count + 1):
        assert f"Signer {n:02} - Ana María <Jones> & Dvořák" in text
    assert "Authority to proceed <review> &" in text
    assert "Authority (signed).pdf" in text
    assert "0123456789abcdef" * 4 in text
    assert text.count(REFERENCE) == pages
    assert f"Page {pages}" in text
    assert "17:26:19 UTC" in text
    assert text.count("Electronic consent recorded") == 1
    assert "Via signing invitation" in text
    assert "not a deed execution certificate" in text
