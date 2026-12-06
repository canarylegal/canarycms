"""One-time authorization codes for Thunderbird / Outlook mail add-ins."""

from __future__ import annotations

import hashlib
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.audit import log_event
from app.canary_public_url import canary_public_url
from app.models import MailPluginAuthCode, MailPluginHandoff, User
from app.password_reset_service import login_access_token

# Allow browser sign-in and MFA before the client redeems the returned code.
PLUGIN_AUTH_TTL = timedelta(minutes=5)
_THUNDERBIRD_REDIRECT_RE = re.compile(
    r"^moz-extension://[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/auth-callback\.html$",
    re.IGNORECASE,
)
_ALLOWED_CLIENTS = frozenset({"thunderbird", "outlook"})


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _hash_code(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def validate_plugin_client(client: str) -> str:
    c = (client or "").strip().lower()
    if c not in _ALLOWED_CLIENTS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported mail client.")
    return c


def validate_plugin_state(state: str) -> str:
    s = (state or "").strip()
    if len(s) < 16 or len(s) > 128:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid state parameter.")
    if not re.fullmatch(r"[A-Za-z0-9._-]+", s):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid state parameter.")
    return s


def validate_plugin_poll_secret(secret: str) -> str:
    value = (secret or "").strip()
    if len(value) < 32 or len(value) > 128 or not re.fullmatch(r"[A-Za-z0-9._-]+", value):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid handoff secret.")
    return value


def validate_plugin_redirect_uri(client: str, redirect_uri: str) -> str:
    uri = (redirect_uri or "").strip()
    if not uri:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="redirect_uri is required.")
    if client == "thunderbird":
        if (_THUNDERBIRD_REDIRECT_RE.fullmatch(uri)
                or uri == canary_public_url().rstrip("/") + "/connect/mail-plugin/callback"):
            return uri
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid redirect URI for Thunderbird.",
        )
    base = canary_public_url().rstrip("/")
    expected = f"{base}/outlook-addin/auth-callback.html"
    if uri != expected:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid redirect URI for Outlook.",
        )
    return uri


def _purge_expired_codes(db: Session, user_id: uuid.UUID) -> None:
    db.execute(delete(MailPluginAuthCode).where(
        MailPluginAuthCode.user_id == user_id, MailPluginAuthCode.expires_at < utcnow()))


def create_plugin_auth_code(
    db: Session,
    *,
    user: User,
    client: str,
    state: str,
    redirect_uri: str,
    mfa_verified: bool = False,
) -> str:
    _purge_expired_codes(db, user.id)
    client_norm = validate_plugin_client(client)
    state_norm = validate_plugin_state(state)
    redirect_norm = validate_plugin_redirect_uri(client_norm, redirect_uri)
    raw = secrets.token_urlsafe(32)
    row = MailPluginAuthCode(
        id=uuid.uuid4(),
        code_sha256=_hash_code(raw),
        user_id=user.id,
        client=client_norm,
        state=state_norm,
        redirect_uri=redirect_norm,
        expires_at=utcnow() + PLUGIN_AUTH_TTL,
        auth_token_version=int(user.auth_token_version),
        mfa_verified=mfa_verified,
        created_at=utcnow(),
    )
    db.add(row)
    db.flush()
    log_event(
        db,
        actor_user_id=user.id,
        action="auth.plugin.authorize",
        entity_type="user",
        entity_id=str(user.id),
        meta={"client": client_norm},
    )
    return raw


def _consume_plugin_code(db: Session, *, code_id: uuid.UUID, user_id: uuid.UUID, client_norm: str) -> str:
    # Match enrollment/authorization lock order. Recheck receipt and expiry after
    # waiting: concurrent redemption must never mint a second staff session.
    user = db.execute(select(User).where(User.id == user_id).with_for_update()
        .execution_options(populate_existing=True)).scalar_one_or_none()
    now = utcnow()
    row = db.execute(select(MailPluginAuthCode).where(
        MailPluginAuthCode.id == code_id, MailPluginAuthCode.consumed_at.is_(None),
        MailPluginAuthCode.expires_at >= now,
    ).with_for_update().execution_options(populate_existing=True)).scalar_one_or_none()
    if (row is None or user is None or not user.is_active
            or row.auth_token_version is None
            or row.auth_token_version != int(user.auth_token_version)):
        raise HTTPException(401, "Invalid or expired authorization code.")
    from app.org_security import firm_mandates_second_factor, user_meets_second_factor_policy
    if firm_mandates_second_factor(db) and (not row.mfa_verified or not
            user_meets_second_factor_policy(db, user.id, is_2fa_enabled=user.is_2fa_enabled)):
        raise HTTPException(403, "Your organisation now requires second-factor verification. Sign in and reconnect the add-in.")
    row.consumed_at = now
    db.add(row)
    token = login_access_token(db, user, mfa_verified=bool(row.mfa_verified))
    log_event(
        db,
        actor_user_id=user.id,
        action="auth.plugin.token",
        entity_type="user",
        entity_id=str(user.id),
        meta={"client": client_norm},
    )
    return token


def exchange_plugin_auth_code(
    db: Session,
    *,
    client: str,
    state: str,
    code: str | None = None,
) -> str:
    client_norm = validate_plugin_client(client)
    state_norm = validate_plugin_state(state)
    raw = (code or "").strip()
    if not raw:
        raise HTTPException(401, "An authorization code is required. Reconnect using an updated mail client.")
    digest = _hash_code(raw)
    identity = db.execute(select(MailPluginAuthCode.id, MailPluginAuthCode.user_id).where(
        MailPluginAuthCode.code_sha256 == digest, MailPluginAuthCode.client == client_norm,
        MailPluginAuthCode.state == state_norm,
    )).first()
    if identity is None:
        raise HTTPException(401, "Invalid or expired authorization code.")
    return _consume_plugin_code(db, code_id=identity.id, user_id=identity.user_id, client_norm=client_norm)


def register_plugin_handoff(db: Session, *, client: str, state: str, poll_secret: str) -> None:
    """Remember the secret Thunderbird keeps. The browser page never receives it."""
    client_norm = validate_plugin_client(client)
    if client_norm != "thunderbird":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported mail client.")
    state_norm = validate_plugin_state(state)
    secret = validate_plugin_poll_secret(poll_secret)
    now = utcnow()
    db.execute(delete(MailPluginHandoff).where(MailPluginHandoff.expires_at < now))
    row = db.get(MailPluginHandoff, state_norm)
    expires = now + PLUGIN_AUTH_TTL
    digest = _hash_code(secret)
    if row is None:
        db.add(MailPluginHandoff(
            state=state_norm, client=client_norm, poll_secret_sha256=digest,
            expires_at=expires, created_at=now,
        ))
    else:
        row.client = client_norm
        row.poll_secret_sha256 = digest
        row.expires_at = expires
        db.add(row)
    db.flush()


def claim_plugin_handoff(db: Session, *, client: str, state: str, poll_secret: str) -> str | None:
    """Return a staff token once Authorise has stored a code, or None while still waiting."""
    client_norm = validate_plugin_client(client)
    if client_norm != "thunderbird":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported mail client.")
    state_norm = validate_plugin_state(state)
    secret = validate_plugin_poll_secret(poll_secret)
    now = utcnow()
    handoff = db.execute(select(MailPluginHandoff).where(
        MailPluginHandoff.state == state_norm,
        MailPluginHandoff.client == client_norm,
        MailPluginHandoff.poll_secret_sha256 == _hash_code(secret),
        MailPluginHandoff.expires_at >= now,
    )).scalar_one_or_none()
    if handoff is None:
        raise HTTPException(401, "Invalid or expired authorization.")
    pending = db.execute(select(MailPluginAuthCode).where(
        MailPluginAuthCode.state == state_norm,
        MailPluginAuthCode.client == client_norm,
        MailPluginAuthCode.consumed_at.is_(None),
        MailPluginAuthCode.expires_at >= now,
    ).order_by(MailPluginAuthCode.created_at.desc())).scalars().first()
    if pending is None:
        return None
    token = _consume_plugin_code(db, code_id=pending.id, user_id=pending.user_id, client_norm=client_norm)
    db.delete(handoff)
    return token
