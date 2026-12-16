"""Signature image content validation (CL-02)."""

from __future__ import annotations

import io

import pytest
from PIL import Image

from app.signature_image import (
    SignatureImageError,
    assert_signature_filename_and_mime,
    signature_storage_filename,
    validate_and_reencode_signature_image,
)


def _png_bytes(*, size: tuple[int, int] = (32, 16)) -> bytes:
    img = Image.new("RGB", size, color=(12, 34, 56))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_rejects_html_labelled_as_png() -> None:
    html = b"<!DOCTYPE html><html><body><script>/* marker */</script></body></html>"
    assert_signature_filename_and_mime("security-test.png", "image/png")
    with pytest.raises(SignatureImageError, match="valid PNG"):
        validate_and_reencode_signature_image(html)


def test_accepts_and_reencodes_real_png() -> None:
    raw = _png_bytes()
    out, mime = validate_and_reencode_signature_image(raw)
    assert mime == "image/png"
    assert out[:8] == b"\x89PNG\r\n\x1a\n"
    img = Image.open(io.BytesIO(out))
    img.load()
    assert img.format == "PNG"
    assert img.size == (32, 16)


def test_rejects_oversized_dimensions() -> None:
    raw = _png_bytes(size=(5000, 10))
    with pytest.raises(SignatureImageError, match="dimensions"):
        validate_and_reencode_signature_image(raw)


def test_storage_filename_forces_png() -> None:
    assert signature_storage_filename("security-test.png") == "security-test.png"
    assert signature_storage_filename("My Sig.JPEG") == "My Sig.png"


def test_rejects_wrong_extension() -> None:
    with pytest.raises(SignatureImageError):
        assert_signature_filename_and_mime("note.html", "text/html")

@pytest.mark.parametrize("image_format", ["BMP", "TIFF"])
def test_rejects_disguised_format_without_invoking_its_decoder(monkeypatch, image_format):
    from PIL import BmpImagePlugin, TiffImagePlugin
    raw = io.BytesIO()
    Image.new("RGB", (2, 2)).save(raw, format=image_format)
    decoder = BmpImagePlugin.BmpImageFile if image_format == "BMP" else TiffImagePlugin.TiffImageFile
    def forbidden(*args, **kwargs):
        pytest.fail("Unsupported image decoder was invoked")
    monkeypatch.setattr(decoder, "_open", forbidden)
    assert_signature_filename_and_mime("signature.png", "image/png")
    with pytest.raises(SignatureImageError):
        validate_and_reencode_signature_image(raw.getvalue())


def test_dimension_limit_is_enforced_before_pixel_decode(monkeypatch):
    from PIL import PngImagePlugin
    raw = _png_bytes(size=(5000, 10))
    def forbidden(*args, **kwargs):
        pytest.fail("Oversized image pixels were decoded")
    monkeypatch.setattr(PngImagePlugin.PngImageFile, "load", forbidden)
    with pytest.raises(SignatureImageError, match="dimensions"):
        validate_and_reencode_signature_image(raw)


@pytest.mark.parametrize("image_format", ["PNG", "JPEG", "GIF", "WEBP"])
def test_supported_formats_remain_supported(image_format):
    raw = io.BytesIO()
    Image.new("RGB", (2, 2), color="white").save(raw, format=image_format)
    out, mime = validate_and_reencode_signature_image(raw.getvalue())
    assert mime == "image/png"
    with Image.open(io.BytesIO(out)) as image:
        assert image.format == "PNG"
        assert image.size == (2, 2)
