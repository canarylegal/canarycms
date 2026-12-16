"""Semver helpers for firm-package requires_canary."""

from __future__ import annotations

import pytest

from app.canary_version import parse_version, version_satisfies


def test_parse_version() -> None:
    assert parse_version("2.0.0") == (2, 0, 0)
    assert parse_version("v2.1.3") == (2, 1, 3)


def test_range_inclusive_major() -> None:
    assert version_satisfies("2.0.0", ">=2.0.0 <3.0.0")
    assert version_satisfies("2.9.9", ">=2.0.0 <3.0.0")
    assert not version_satisfies("3.0.0", ">=2.0.0 <3.0.0")
    assert not version_satisfies("1.9.9", ">=2.0.0 <3.0.0")


def test_invalid_spec() -> None:
    with pytest.raises(ValueError):
        version_satisfies("2.0.0", "banana")


def test_default_product_version_is_v3(monkeypatch):
    from app.canary_version import canary_product_version
    monkeypatch.delenv("CANARY_PRODUCT_VERSION", raising=False)
    assert canary_product_version() == "3.0.0"


@pytest.mark.parametrize("version", ["2.0.0", "3.0.0", "3.9.9"])
def test_v3_package_compatibility_range(version):
    assert version_satisfies(version, ">=2.0.0 <4.0.0")
    assert not version_satisfies("4.0.0", ">=2.0.0 <4.0.0")
