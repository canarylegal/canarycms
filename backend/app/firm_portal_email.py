"""Validated presentation-only settings for client-facing portal emails."""
from __future__ import annotations

import json
import logging
import os
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.canary_version import canary_product_version, version_satisfies

log = logging.getLogger(__name__)

# Authentication emails accept branding, but never additional instructional copy.
INTRO_KINDS = frozenset({
    'portal_contact_access', 'portal_contact_folder', 'portal_matter_exchange_shared',
    'portal_contact_files_added', 'portal_form_sent', 'portal_quote_sent',
    'docusign_sign_requested', 'canary_sign_requested', 'canary_sign_reminded',
})
CLIENT_KINDS = INTRO_KINDS | {'portal_login_otp', 'portal_access_code_reset'}
Text = Annotated[str, Field(max_length=500)]
Colour = Annotated[str, Field(pattern=r'^#[0-9a-fA-F]{6}$')]


class PortalEmailBranding(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)

    version: Literal[1] = 1
    accent_colour: Colour = '#162E49'
    highlight_colour: Colour = '#EEF2F8'
    footer_lines: list[Text] = Field(default_factory=list, max_length=5)
    introductions: dict[str, Text] = Field(default_factory=dict)

    @field_validator('version', mode='before')
    @classmethod
    def exact_version(cls, value):
        if type(value) is not int or value != 1:
            raise ValueError('Unsupported portal email contract version')
        return value

    @field_validator('accent_colour', 'highlight_colour')
    @classmethod
    def accessible_colour(cls, value, info):
        def luminance(colour):
            channels = [int(colour[i:i + 2], 16) / 255 for i in (1, 3, 5)]
            linear = [c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4 for c in channels]
            return sum(c * w for c, w in zip(linear, (.2126, .7152, .0722)))
        lum = luminance(value)
        contrast = 1.05 / (lum + .05) if info.field_name == 'accent_colour' else (lum + .05) / (luminance('#0F172A') + .05)
        if contrast < 4.5:
            raise ValueError('Colour must provide at least 4.5:1 text contrast')
        return value

    @field_validator('introductions')
    @classmethod
    def known_introductions(cls, value):
        if set(value) - INTRO_KINDS:
            raise ValueError('Unsupported email introduction')
        return value

    @field_validator('footer_lines', 'introductions')
    @classmethod
    def plain_text(cls, value):
        texts = value.values() if isinstance(value, dict) else value
        if any(any(ord(c) < 32 or 127 <= ord(c) <= 159 for c in text) for text in texts):
            raise ValueError('Use single-line plain text without control characters')
        return value


def load_portal_email_branding() -> PortalEmailBranding:
    """Read afresh per email; malformed or detached packages cannot block delivery."""
    root = (os.getenv('FIRM_PACKAGE_DIR') or '').strip()
    module = (os.getenv('FIRM_MODULE_DIR') or '').strip()
    directory = Path(root).expanduser() if root else Path(module).expanduser().parent if module else Path('/firm')
    try:
        # Bound the read, including when a file changes between stat and read.
        with (directory / 'canary-firm.json').open('rb') as stream:
            content = stream.read(256_001)
        if len(content) > 256_000:
            raise ValueError('Firm manifest too large')
        manifest = json.loads(content)
        if (not isinstance(manifest, dict) or type(manifest.get('version')) is not int
                or manifest['version'] != 1 or not isinstance(manifest.get('package_id'), str)
                or not manifest['package_id'].strip()):
            raise ValueError('Invalid firm manifest')
        if manifest.get('portal_email') is None:
            return PortalEmailBranding()
        if not version_satisfies(canary_product_version(), str(manifest.get('requires_canary') or '>=0.0.0')):
            raise ValueError('Incompatible firm package')
        settings = manifest['portal_email']
        if not isinstance(settings, dict) or 'version' not in settings:
            raise ValueError('Portal email contract version required')
        return PortalEmailBranding.model_validate(settings)
    except FileNotFoundError:
        return PortalEmailBranding()
    except (OSError, ValueError, TypeError):
        # Do not log the manifest, recipient, access codes or arbitrary package text.
        log.warning('Invalid or unavailable firm portal email branding; using Core defaults')
        return PortalEmailBranding()


def plain_text_extras(body: str, branding: PortalEmailBranding, kind: str) -> str:
    intro = branding.introductions.get(kind, '')
    if intro:
        body = intro + '\n\n' + body
    footer = [line for line in branding.footer_lines if line]
    if footer:
        body += '\n\n' + '\n'.join(footer)
    return body
