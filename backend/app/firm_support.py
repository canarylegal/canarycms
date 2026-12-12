"""Versioned, declarative Support slot supplied by the attached firm package.

Only basic contact metadata is retained when the package becomes unavailable.
Actions and recipients are always read afresh; cached metadata cannot send tickets.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator
from sqlalchemy.orm import Session

from app.canary_version import canary_product_version, version_satisfies
from app.models import FirmSettings


class StrictModel(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)


def help_url(value: str | None) -> str | None:
    if value is None:
        return None
    url = urlsplit(value)
    if (url.scheme != 'https' or not url.hostname or url.username is not None
            or url.password is not None or any(ord(c) <= 32 or ord(c) == 127 for c in value)
            or (url.port is not None and not 1 <= url.port <= 65535)):
        raise ValueError('Use an HTTPS URL without credentials or whitespace.')
    return value


class Contact(StrictModel):
    email: EmailStr | None = None
    phone: str | None = Field(default=None, min_length=1, max_length=60, pattern=r'^[0-9+(). xX-]+$')
    url: str | None = Field(default=None, max_length=2000)
    _url = field_validator('url')(help_url)

    @model_validator(mode='after')
    def reachable(self):
        if not (self.email or self.phone or self.url):
            raise ValueError('Provide at least one fallback contact method.')
        return self


class Action(StrictModel):
    id: str = Field(pattern=r'^[a-z][a-z0-9_-]{0,39}$')
    label: str = Field(min_length=1, max_length=80)
    type: Literal['email', 'link']
    category: Literal['support', 'bug'] = 'support'
    recipient: EmailStr | None = None
    url: str | None = Field(default=None, max_length=2000)
    _url = field_validator('url')(help_url)

    @model_validator(mode='after')
    def destination(self):
        if self.type == 'email' and (not self.recipient or self.url is not None):
            raise ValueError('An email action needs a recipient only.')
        if self.type == 'link' and (not self.url or self.recipient is not None):
            raise ValueError('A link action needs an HTTPS URL only.')
        return self


class Support(StrictModel):
    version: Literal[1]
    provider: str = Field(min_length=1, max_length=120)
    contact: Contact
    actions: list[Action] = Field(default_factory=list, max_length=8)

    @field_validator('version', mode='before')
    @classmethod
    def exact_version(cls, value):
        if type(value) is not int or value != 1:
            raise ValueError('Unsupported Support contract.')
        return value

    @model_validator(mode='after')
    def unique_actions(self):
        if len({a.id for a in self.actions}) != len(self.actions):
            raise ValueError('Support action ids must be unique.')
        return self


class SupportView(StrictModel):
    state: Literal['unconfigured', 'available', 'unavailable']
    provider: str = ''
    contact: Contact | None = None
    actions: list[Action] = Field(default_factory=list)
    revision: str = ''
    message: str = ''


class ContactSnapshot(StrictModel):
    source: str
    package_id: str
    provider: str = Field(min_length=1, max_length=120)
    contact: Contact


def source_path() -> Path:
    root = (os.getenv('FIRM_PACKAGE_DIR') or '').strip()
    if root:
        return Path(root).expanduser().resolve() / 'canary-firm.json'
    module = (os.getenv('FIRM_MODULE_DIR') or '').strip()
    return ((Path(module).expanduser().resolve().parent if module else Path('/firm')) / 'canary-firm.json')


def _cache(db: Session, snapshot: ContactSnapshot | None) -> None:
    firm = db.get(FirmSettings, 1)
    value = snapshot.model_dump_json() if snapshot else None
    if firm is None:
        if value is None:
            return
        firm = FirmSettings(id=1)
        db.add(firm)
    if firm.support_contact_cache_json != value:
        firm.support_contact_cache_json = value
        db.commit()


def _fallback(db: Session, source: Path) -> SupportView:
    firm = db.get(FirmSettings, 1)
    try:
        cached = ContactSnapshot.model_validate_json(firm.support_contact_cache_json or '') if firm else None
    except ValueError:
        cached = None
    if cached and cached.source == str(source):
        return SupportView(state='unavailable', provider=cached.provider, contact=cached.contact,
                           message='Support options are temporarily unavailable. You can still contact your provider directly.')
    return SupportView(state='unconfigured')


def configuration(db: Session) -> tuple[SupportView, str]:
    """Resolve every request, including submission, without using the module UI cache."""
    source = source_path()
    try:
        if source.stat().st_size > 256_000:
            raise ValueError('Package manifest too large')
        raw = json.loads(source.read_text(encoding='utf-8'))
        if (not isinstance(raw, dict) or type(raw.get('version')) is not int or raw['version'] != 1
                or not isinstance(raw.get('package_id'), str) or not raw['package_id'].strip()):
            raise ValueError('Unsupported firm package')
        firm = db.get(FirmSettings, 1)
        try:
            cached = ContactSnapshot.model_validate_json(firm.support_contact_cache_json or '') if firm else None
        except ValueError:
            cached = None
        if cached and cached.package_id != raw['package_id']:
            _cache(db, None)  # A replacement package must not inherit the former provider.
        if raw.get('support') is None:
            _cache(db, None)  # Explicit removal must not resurrect cached Support.
            return SupportView(state='unconfigured'), raw['package_id']
        config = Support.model_validate(raw['support'])
        snapshot = ContactSnapshot(source=str(source), package_id=raw['package_id'],
                                   provider=config.provider, contact=config.contact)
        _cache(db, snapshot)
        if not version_satisfies(canary_product_version(), str(raw.get('requires_canary') or '>=0.0.0')):
            return _fallback(db, source), raw['package_id']
        revision = hashlib.sha256(json.dumps({'package_id': raw['package_id'],
            'package_version': raw.get('package_version'), 'requires_canary': raw.get('requires_canary'),
            'support': config.model_dump(mode='json')}, sort_keys=True).encode()).hexdigest()
        return SupportView(state='available', provider=config.provider, contact=config.contact,
                           actions=config.actions, revision=revision), raw['package_id']
    except (OSError, ValueError, TypeError):
        return _fallback(db, source), ''
