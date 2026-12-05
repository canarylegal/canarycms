"""Printable, searchable completion records for newly signed documents."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate


CONSENT_VERSION = "england-wales-v1"
CONSENT_WORDING = (
    "I agree to sign this document electronically. My signature is intended to be my electronic "
    "signature under the law of England and Wales."
)
_REGULAR = "CanaryCertificateSans"
_BOLD = "CanaryCertificateSansBold"
_MARGIN = 49
_INK = colors.HexColor("#172334")
_MUTED = colors.HexColor("#495766")
_RULE = colors.HexColor("#b7c0c6")


@dataclass(frozen=True)
class CertificateSigner:
    name: str
    signed_at: datetime | None
    access_method: str | None = None
    consent_version: str | None = None


@dataclass(frozen=True)
class CertificateEvent:
    at: datetime
    description: str


@lru_cache(maxsize=1)
def _register_fonts() -> None:
    fonts = Path(__file__).with_name("fonts")
    pdfmetrics.registerFont(TTFont(_REGULAR, str(fonts / "DejaVuSans.ttf")))
    pdfmetrics.registerFont(TTFont(_BOLD, str(fonts / "DejaVuSans-Bold.ttf")))


def _utc(value: datetime) -> datetime:
    return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).astimezone(timezone.utc)


def _timestamp(value: datetime | None) -> str:
    return _utc(value).strftime("%d %b %Y, %H:%M:%S UTC") if value is not None else "Not recorded"


def build_audit_certificate_pdf(
    *,
    subject: str,
    matter_label: str,
    signers: Sequence[CertificateSigner],
    events: Sequence[CertificateEvent],
    completed_at: datetime,
    request_id: str,
    signed_filename: str,
    signed_sha256: str,
    firm_name: str | None = None,
) -> bytes:
    _register_fonts()
    stream = BytesIO()
    document = SimpleDocTemplate(
        stream,
        pagesize=A4,
        leftMargin=_MARGIN,
        rightMargin=_MARGIN,
        topMargin=68,
        bottomMargin=65,
        title="Canary Sign | Certificate of Completion",
        author="Canary Sign",
        subject="Electronic signature completion record",
    )
    styles = {
        "brand": ParagraphStyle("brand", fontName=_BOLD, fontSize=9, leading=12, textColor=_MUTED, spaceAfter=12, keepWithNext=True),
        "title": ParagraphStyle("title", fontName=_BOLD, fontSize=23, leading=29, textColor=_INK, spaceAfter=8, keepWithNext=True),
        "subject": ParagraphStyle("subject", fontName=_BOLD, fontSize=14, leading=19, textColor=_INK, spaceAfter=10),
        "body": ParagraphStyle("body", fontName=_REGULAR, fontSize=10.5, leading=15, textColor=_INK, spaceAfter=5),
        "heading": ParagraphStyle("heading", fontName=_BOLD, fontSize=12, leading=16, textColor=_INK, spaceBefore=15, spaceAfter=7, keepWithNext=True),
        "signer": ParagraphStyle("signer", fontName=_BOLD, fontSize=10.5, leading=15, textColor=_INK, spaceBefore=5, spaceAfter=1, keepWithNext=True),
        "detail": ParagraphStyle("detail", fontName=_REGULAR, fontSize=9.5, leading=14, textColor=_MUTED, spaceAfter=4),
    }

    def line(value: str, style: str = "body") -> Paragraph:
        # Paragraph markup must never interpret names, filenames or matter titles as tags.
        return Paragraph(escape(" ".join(value.split())), styles[style])

    count = len(signers)
    story = [
        line(f"{firm_name} · via Canary Sign" if firm_name else "Canary Sign", "brand"),
        line("Certificate of Completion", "title"),
        line(subject.strip() or "Untitled document", "subject"),
        line(f"Matter: {matter_label.strip() or 'Not recorded'}"),
        line(f"Completed: {_timestamp(completed_at)} · {count} {'signer' if count == 1 else 'signers'}"),
        line("England & Wales electronic signature record. This is not a deed execution certificate.", "detail"),
        line("Signers", "heading"),
    ]
    for number, signer in enumerate(signers, start=1):
        story.append(line(f"{number}. {signer.name.strip() or 'Signer'}", "signer"))
        signed = f"Signed: {_timestamp(signer.signed_at)}"
        if signer.access_method:
            signed += f" · Via {signer.access_method}"
        if signer.consent_version == CONSENT_VERSION:
            signed += " · Electronic consent recorded"
        story.append(line(signed, "detail"))

    story.append(line("Recorded events", "heading"))
    for event in sorted(events, key=lambda event: _utc(event.at)):
        story.append(line(f"{_timestamp(event.at)} · {event.description}", "detail"))
    if any(signer.consent_version == CONSENT_VERSION for signer in signers):
        story += [
            line("Consent wording", "heading"),
            line(f"“{CONSENT_WORDING}”", "detail"),
        ]
    story += [
        line("Match this record to the signed PDF", "heading"),
        line(f"File: {signed_filename}"),
        line(f"SHA-256: {signed_sha256}"),
        line("A matching SHA-256 identifies the same PDF bytes. The fingerprint does not authenticate this certificate or constitute a digital PDF signature.", "detail"),
    ]

    def page_footer(canvas, doc) -> None:
        width, height = A4
        canvas.saveState()
        canvas.setStrokeColor(_RULE)
        canvas.setLineWidth(0.6)
        canvas.line(_MARGIN, height - 46, width - _MARGIN, height - 46)
        # Use the same logical reading position on each page. The title appears only once.
        canvas.setFont(_REGULAR, 8)
        canvas.setFillColor(_MUTED)
        canvas.drawString(_MARGIN, height - 38, f"Canary Sign · Request {request_id}")
        canvas.line(_MARGIN, 48, width - _MARGIN, 48)
        canvas.drawRightString(width - _MARGIN, 34, f"Page {doc.page}")
        canvas.restoreState()

    document.build(story, onFirstPage=page_footer, onLaterPages=page_footer)
    return stream.getvalue()
