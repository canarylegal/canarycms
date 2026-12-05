"""Canvas ink and PDF.js viewport geometry in completed signature PDFs."""

from __future__ import annotations

import base64
import io
import shutil
import subprocess

import pikepdf
import pytest
from PIL import Image, ImageDraw

from app.canary_sign_pdf import PdfStamp, stamp_from_field_value, stamp_signed_pdf


def _png(image: Image.Image) -> bytes:
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def _pdf(
    *,
    page_size: tuple[int, int] = (200, 120),
    content: bytes = b"",
    media: tuple[int, int, int, int] | None = None,
    crop: tuple[int, int, int, int] | None = None,
    rotation: int = 0,
    user_unit: int = 1,
) -> bytes:
    with pikepdf.Pdf.new() as pdf:
        page = pdf.add_blank_page(page_size=page_size)
        if media is not None:
            page["/MediaBox"] = pikepdf.Array(media)
        if crop is not None:
            pdf.Root.Pages["/CropBox"] = pikepdf.Array(crop)
        if rotation:
            pdf.Root.Pages["/Rotate"] = rotation
        if user_unit != 1:
            page["/UserUnit"] = user_unit
        # Provide a built-in font so the original page can contain real text.
        page.resources["/Font"] = pikepdf.Dictionary(F1=pikepdf.Dictionary(
            Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica
        ))
        if content:
            page["/Contents"] = pdf.make_stream(content)
        buf = io.BytesIO()
        pdf.save(buf)
        return buf.getvalue()


def _stamp_data(page: pikepdf.Page) -> list[tuple[list[float], pikepdf.Stream]]:
    stamps = []
    operations = list(pikepdf.parse_content_stream(page))
    for i, (args, operator) in enumerate(operations):
        if str(operator) != "Do" or not str(args[0]).startswith("/CanaryStamp"):
            continue
        matrix, transform = operations[i - 1]
        assert str(transform) == "cm"
        stamps.append((list(map(float, matrix)), page.resources.XObject[str(args[0])]))
    return stamps


def _render(pdf: bytes, *, dpi: int = 144) -> Image.Image:
    pdftoppm = shutil.which("pdftoppm")
    if pdftoppm is None:
        pytest.skip("Poppler pdftoppm is not installed")
    result = subprocess.run(
        [pdftoppm, "-r", str(dpi), "-cropbox", "-singlefile", "-png", "-"],
        input=pdf, capture_output=True, check=True, timeout=15,
    )
    with Image.open(io.BytesIO(result.stdout)) as img:
        return img.convert("RGB")


def _padded_ink() -> Image.Image:
    img = Image.new("RGBA", (180, 90), (42, 170, 100, 0))
    draw = ImageDraw.Draw(img)
    draw.rectangle((42, 18, 51, 37), fill=(240, 16, 20, 255))
    draw.rectangle((42, 18, 81, 22), fill=(240, 16, 20, 255))
    draw.rectangle((72, 33, 81, 37), fill=(10, 70, 200, 128))
    return img


def test_stamp_keeps_unmodified_alpha_and_fits_ink_not_canvas() -> None:
    img = _padded_ink()
    raw = _pdf()
    assert raw.startswith(b"%PDF-1.3")
    signed = stamp_signed_pdf(raw, [PdfStamp(1, 10, 20, 50, 50, png_bytes=_png(img))])
    with pikepdf.open(io.BytesIO(signed)) as pdf:
        [(matrix, image)] = _stamp_data(pdf.pages[0])
        assert matrix == pytest.approx((90, 0, 0, 45, 20 + 100 / 28, 48))
        ink = img.crop((42, 18, 82, 38))
        assert (image.Width, image.Height, image.ColorSpace, image.BitsPerComponent) == (
            40, 20, pikepdf.Name.DeviceRGB, 8,
        )
        assert image.read_bytes() == ink.convert("RGB").tobytes()
        assert image.SMask.ColorSpace == pikepdf.Name.DeviceGray
        assert image.SMask.BitsPerComponent == 8
        assert (image.SMask.Width, image.SMask.Height) == (40, 20)
        assert image.SMask.read_bytes() == ink.getchannel("A").tobytes()
        assert float(pdf.pdf_version) >= 1.4


def test_poppler_preserves_shading_printed_rules_and_text_under_ink() -> None:
    raw = _pdf(content=(
        b"0.70 0.82 0.62 rg 0 0 200 120 re f\n"
        b"0 G 1.5 w 15 45 m 145 45 l S 47 68 m 103 68 l S\n"
        b"0 g BT /F1 8 Tf 52 57 Td (Existing text) Tj ET\n"
        # Leave a clip and a CTM active on this page to verify isolation.
        b"1 0 0 1 4 5 cm 0 0 10 10 re W n\n"
    ))
    stamped = stamp_signed_pdf(raw, [PdfStamp(1, 10, 20, 50, 50, png_bytes=_png(_padded_ink()))])
    base = _render(raw)
    out = _render(stamped)
    # Opaque red stroke, untouched interior (including original text/rule),
    # unchanged baseline, and a once-composited half-transparent stroke.
    assert out.getpixel((55, 75)) == (240, 16, 20)
    assert out.crop((100, 88, 179, 132)).tobytes() == base.crop((100, 88, 179, 132)).tobytes()
    assert out.getpixel((140, 150)) == base.getpixel((140, 150)) == (0, 0, 0)
    point = (198, 132)
    expected = tuple((fg * 128 + bg * 127) / 255 for fg, bg in zip((10, 70, 200), base.getpixel(point)))
    assert out.getpixel(point) == pytest.approx(expected, abs=2)


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
def test_poppler_stamp_follows_pdfjs_view_on_inherited_rotations_and_cropbox(rotation: int) -> None:
    raw = _pdf(media=(-30, 20, 230, 170), crop=(27, 38, 187, 138), rotation=rotation)
    stamped = stamp_signed_pdf(raw, [PdfStamp(1, 25, 10, 50, 60, png_bytes=_png(_padded_ink()))])
    image = _render(stamped, dpi=288)
    vw, vh = (100, 160) if rotation in (90, 270) else (160, 100)
    assert image.size == (vw * 4, vh * 4)
    stamp_x = vw * 0.25 + vw * 0.50 / 28
    stamp_w = vw * 0.50 * (1 - 2 / 28)
    stamp_h = stamp_w / 2
    stamp_y = vh * (0.10 + 0.60 * 0.80) - stamp_h

    def pixel(x: float, y: float) -> tuple[int, int, int]:
        return image.getpixel((round(x * 4), round(y * 4)))

    assert pixel(stamp_x + stamp_w * 0.10, stamp_y + stamp_h * 0.2) == (240, 16, 20)
    assert pixel(stamp_x + stamp_w * 0.90, stamp_y + stamp_h * 0.88) == pytest.approx((132, 162, 227), abs=2)
    assert pixel(stamp_x - 2, stamp_y + stamp_h * 0.2) == (255, 255, 255)
    assert pixel(stamp_x + stamp_w * 0.90, stamp_y + stamp_h + 2) == (255, 255, 255)


@pytest.mark.parametrize(("crop", "expected"), [
    ((-60, -10, 170, 120), (13.5, 0, 0, 13.5, -9.28571429, 95.6)),
    ((170, 120, -60, -10), (13.5, 0, 0, 13.5, -9.28571429, 95.6)),
    ((300, 300, 400, 400), (20.25, 0, 0, 20.25, -3.07142857, 133.4)),
])
def test_cropbox_intersects_mediabox_and_disjoint_cropbox_falls_back(
    crop: tuple[int, int, int, int], expected: tuple[float, ...]
) -> None:
    png = _png(Image.new("RGB", (4, 4), "black"))
    raw = _pdf(media=(-30, 20, 230, 170), crop=crop)
    signed = stamp_signed_pdf(raw, [PdfStamp(1, 10, 10, 10, 18, png_bytes=png)])
    with pikepdf.open(io.BytesIO(signed)) as pdf:
        [(matrix, _)] = _stamp_data(pdf.pages[0])
        assert matrix == pytest.approx(expected)


def test_small_initials_field_keeps_ink_and_relaxes_insets() -> None:
    initials = Image.new("RGBA", (500, 140))
    ImageDraw.Draw(initials).line([(480, 100), (490, 100), (490, 125)], fill="black", width=3)
    stamp = stamp_from_field_value(
        page=1, x_pct=10, y_pct=20, w_pct=0.75, h_pct=1.5, field_type="initials",
        value={"png_b64": "data:image/png;base64," + base64.b64encode(_png(initials)).decode()},
    )
    assert stamp is not None
    raw = _pdf(page_size=(100, 100))
    signed = stamp_signed_pdf(raw, [stamp])
    with pikepdf.open(io.BytesIO(signed)) as pdf:
        [(matrix, image)] = _stamp_data(pdf.pages[0])
        ink_w, ink_h = map(int, (image.Width, image.Height))
        assert ink_w < 15 and ink_h < 30
        scale = min(0.375 / ink_w, 0.75 / ink_h)
        assert matrix == pytest.approx((ink_w * scale, 0, 0, ink_h * scale, 10.1875, 78.95))
        assert len(image.SMask.read_bytes()) == ink_w * ink_h


def test_point_minimums_account_for_user_unit() -> None:
    raw = _pdf(page_size=(100, 100), user_unit=2)
    stamp = PdfStamp(1, 10, 20, 6, 2, png_bytes=_png(Image.new("RGB", (4, 4), "black")))
    signed = stamp_signed_pdf(raw, [stamp])
    with pikepdf.open(io.BytesIO(signed)) as pdf:
        [(matrix, _)] = _stamp_data(pdf.pages[0])
        assert matrix == pytest.approx((7 / 6, 0, 0, 7 / 6, 10 + 1 / 3, 78.5))


@pytest.mark.parametrize("field_type", ["initials", "signature", "printed_name", "date"])
def test_plain_text_fallback_retains_whole_text_on_narrow_field(field_type: str) -> None:
    stamp = stamp_from_field_value(
        page=1, x_pct=10, y_pct=20, w_pct=1, h_pct=5, field_type=field_type,
        value={"text": "Morgan Alexandra " * 12 + "Y"},
    )
    assert stamp is not None
    signed = stamp_signed_pdf(_pdf(), [stamp])
    with pikepdf.open(io.BytesIO(signed)) as pdf:
        [(matrix, image)] = _stamp_data(pdf.pages[0])
        assert int(image.Width) > 60 * int(image.Height)
        assert matrix[0] == pytest.approx(1.0)
        assert matrix[0] / matrix[3] == pytest.approx(int(image.Width) / int(image.Height), rel=5e-6)


def test_legacy_opaque_png_renders_without_inventing_transparency() -> None:
    image = Image.new("RGB", (10, 10), (255, 255, 255))
    ImageDraw.Draw(image).line((2, 2, 7, 7), fill=(0, 0, 0), width=2)
    stamp = stamp_from_field_value(
        page=1, x_pct=10, y_pct=20, w_pct=15, h_pct=15, field_type="signature",
        value={"image_b64": base64.b64encode(_png(image)).decode()},
    )
    assert stamp is not None
    signed = stamp_signed_pdf(_pdf(), [stamp])
    with pikepdf.open(io.BytesIO(signed)) as pdf:
        [(_, rendered)] = _stamp_data(pdf.pages[0])
        assert "/SMask" not in rendered
        assert (rendered.Width, rendered.Height) == (10, 10)
        assert rendered.read_bytes() == image.tobytes()


def test_empty_transparency_does_not_change_source_pdf() -> None:
    raw = _pdf()
    stamp = PdfStamp(1, 10, 20, 15, 15, png_bytes=_png(Image.new("RGBA", (20, 20))))
    assert stamp_signed_pdf(raw, [stamp]) == raw


def test_multiple_stamps_are_drawn_without_replacing_existing_resources() -> None:
    raw = _pdf(content=b"0 G 1 w 0 0 m 100 100 l S\n")
    signed = stamp_signed_pdf(raw, [
        PdfStamp(1, 10, 20, 15, 15, text="Morgan Smith", style="signature"),
        PdfStamp(1, 20, 40, 15, 15, text="MS", style="signature"),
    ])
    with pikepdf.open(io.BytesIO(signed)) as pdf:
        page = pdf.pages[0]
        assert "/F1" in page.resources.Font
        assert len(_stamp_data(page)) == 2
        operations = [str(op) for _, op in pikepdf.parse_content_stream(page)]
        assert operations.count("q") == operations.count("Q") == 3
        assert operations.index("S") < operations.index("Do")
