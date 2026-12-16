"""Security hardening unit tests for audit, JWT default, upload MIME, and TOTP."""

from __future__ import annotations

import json
import os

import pytest
from fastapi import HTTPException
import jwt

from app.audit import _safe_meta_json, log_event
from app.feature_flags import onlyoffice_callback_require_jwt
from app.routers.onlyoffice import _decode_callback_payload
from app.totp_secrets import decrypt_totp_secret, encrypt_totp_secret
from app.upload_limits import content_disposition_for_mime
from unittest.mock import MagicMock


def test_safe_meta_json_stays_valid_when_truncated() -> None:
    meta = {"note": "x" * 20_000, "ok": True}
    raw = _safe_meta_json(meta)
    assert len(raw) <= 8000
    parsed = json.loads(raw)
    assert parsed.get("_truncated") is True


def test_log_event_does_not_commit(monkeypatch: pytest.MonkeyPatch) -> None:
    commits: list[str] = []
    adds: list[object] = []

    class FakeDb:
        def add(self, obj) -> None:
            adds.append(obj)

        def flush(self) -> None:
            pass

        def commit(self) -> None:
            commits.append("commit")

    monkeypatch.setenv("JWT_SECRET", "test-secret-for-audit")
    log_event(FakeDb(), actor_user_id=None, action="test.action", meta={"a": 1})
    assert adds
    assert commits == []


def test_onlyoffice_jwt_required_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ONLYOFFICE_CALLBACK_REQUIRE_JWT", raising=False)
    assert onlyoffice_callback_require_jwt() is True
    monkeypatch.setenv("ONLYOFFICE_JWT_SECRET", "test-onlyoffice-secret")
    body = {"status": 2, "key": "abc123"}
    req = MagicMock()
    req.headers = {}
    with pytest.raises(HTTPException) as exc:
        _decode_callback_payload(req, body)
    assert exc.value.status_code == 401


def test_onlyoffice_jwt_opt_out(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ONLYOFFICE_CALLBACK_REQUIRE_JWT", "0")
    monkeypatch.setenv("ONLYOFFICE_JWT_SECRET", "test-onlyoffice-secret")
    assert onlyoffice_callback_require_jwt() is False
    req = MagicMock()
    req.headers = {}
    out = _decode_callback_payload(req, {"status": 2, "key": "abc123"})
    assert out["key"] == "abc123"


def test_content_disposition_allowlist() -> None:
    assert content_disposition_for_mime("application/pdf", download=False) == "inline"
    assert content_disposition_for_mime("application/zip", download=False) == "attachment"
    assert content_disposition_for_mime("image/png", download=False) == "inline"
    assert content_disposition_for_mime("image/jpeg", download=False) == "inline"
    assert content_disposition_for_mime("image/svg+xml", download=False) == "attachment"
    assert content_disposition_for_mime("image/bmp", download=False) == "attachment"
    assert content_disposition_for_mime("application/pdf", download=True) == "attachment"


def test_get_db_commits_pending_work_on_success() -> None:
    from app.db import get_db

    commits: list[str] = []
    rollbacks: list[str] = []

    class FakeSession:
        info = {}
        def commit(self) -> None:
            commits.append("commit")

        def rollback(self) -> None:
            rollbacks.append("rollback")

        def close(self) -> None:
            pass

    import app.db as dbmod

    fake = FakeSession()
    original = dbmod.SessionLocal
    dbmod.SessionLocal = lambda: fake  # type: ignore[assignment]
    try:
        g = dbmod.get_db()
        next(g)
        try:
            next(g)
        except StopIteration:
            pass
        assert commits == ["commit"]
        assert rollbacks == []

        commits.clear()
        g2 = dbmod.get_db()
        next(g2)
        with pytest.raises(RuntimeError):
            g2.throw(RuntimeError("boom"))
        assert rollbacks == ["rollback"]
        assert commits == []
    finally:
        dbmod.SessionLocal = original


def test_commit_keeping_stored_file_retains_on_uncertain_commit(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    from pathlib import Path

    from app import file_storage as fs

    monkeypatch.setattr(fs, "FILES_ROOT", tmp_path.resolve())
    target = tmp_path / "orphan.bin"
    target.write_bytes(b"x")

    class BoomDb:
        def commit(self) -> None:
            raise RuntimeError("db down")

    with pytest.raises(RuntimeError, match="db down"):
        fs.commit_keeping_stored_file(BoomDb(), target)
    # Failure may mean the acknowledgement was lost after a successful commit.
    assert target.read_bytes() == b"x"


def test_pending_stored_file_keeps_after_keep(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app import file_storage as fs

    monkeypatch.setattr(fs, "FILES_ROOT", tmp_path.resolve())
    target = tmp_path / "keep.bin"
    target.write_bytes(b"y")
    with fs.PendingStoredFile(target) as pending:
        pending.keep()
    assert target.exists()
    target2 = tmp_path / "drop.bin"
    target2.write_bytes(b"z")
    with fs.PendingStoredFile(target2):
        pass
    assert not target2.exists()


def test_totp_roundtrip(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("JWT_SECRET", "unit-test-jwt-secret-value")
    monkeypatch.delenv("DATA_ENCRYPTION_KEY", raising=False)
    plain = "JBSWY3DPEHPK3PXP"
    enc = encrypt_totp_secret(plain)
    assert enc != plain
    assert decrypt_totp_secret(enc) == plain
    # Legacy plaintext still accepted
    assert decrypt_totp_secret(plain) == plain


def _legacy_hs256_token(claims, secret, algorithm="HS256"):
    """Produce the existing wire format without relying on the replacement JWT library."""
    import base64
    import hashlib
    import hmac
    def b64(value):
        return base64.urlsafe_b64encode(value).rstrip(b"=")
    header = b64(json.dumps({"alg": algorithm, "typ": "JWT"}).encode())
    payload = b64(json.dumps(claims).encode())
    message = header + b"." + payload
    return (message + b"." + b64(hmac.new(secret.encode(), message, hashlib.sha256).digest())).decode()


def test_pre_upgrade_access_tokens_remain_valid():
    import time
    from app.security import JWT_SECRET, decode_access_token
    token = _legacy_hs256_token({"sub": "legacy-user", "role": "admin", "mfa": True,
                               "pwd": True, "iat": int(time.time()) - 10,
                               "exp": int(time.time()) + 600}, JWT_SECRET)
    assert decode_access_token(token).user_id == "legacy-user"


@pytest.mark.parametrize("variant", ["expired", "wrong-key", "wrong-algorithm"])
def test_legacy_token_validation_stays_strict(variant):
    import time
    from app.security import JWT_SECRET, decode_access_token
    claims = {"sub": "legacy-user", "role": "admin", "exp": int(time.time()) + 600}
    if variant == "expired":
        claims["exp"] = 1
    token = _legacy_hs256_token(claims, "wrong-key" if variant == "wrong-key" else JWT_SECRET,
                               "HS512" if variant == "wrong-algorithm" else "HS256")
    with pytest.raises(ValueError):
        decode_access_token(token)
