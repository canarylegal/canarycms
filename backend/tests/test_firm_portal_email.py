"""Package presentation cannot replace Core's email security or routing."""
import json
from copy import deepcopy
from types import SimpleNamespace

import pytest
from lxml import html

from app import alert_dispatch, alert_templates
from app.firm_portal_email import CLIENT_KINDS, PortalEmailBranding, load_portal_email_branding

BRANDING = {'version': 1, 'accent_colour': '#173F46', 'highlight_colour': '#F4EFE5',
    'footer_lines': ['Ashbourne & Finch', 'Fictional demonstration firm'],
    'introductions': {'portal_quote_sent': 'Your next chapter, clearly explained.'}}
MANIFEST = {'version': 1, 'package_id': 'test-firm', 'requires_canary': '>=2.0.0 <3.0.0', 'portal_email': BRANDING}
CONTEXT = {'contact_name': 'Client & Co', 'portal_url': 'https://portal.example.com/quote?token=core-only&v=1',
    'sign_url': 'https://portal.example.com/sign?token=core-only', 'access_code': 'CORE-CODE-123',
    'otp_code': '654321', 'form_name': 'Client details', 'matter_label': 'Example matter',
    'filename': 'Agreement.pdf', 'filenames': ['Letter.pdf'], 'area_label': 'Documents'}

@pytest.fixture
def package(tmp_path, monkeypatch):
    monkeypatch.setenv('FIRM_PACKAGE_DIR', str(tmp_path))
    monkeypatch.setenv('CANARY_PRODUCT_VERSION', '2.0.0')
    path = tmp_path / 'canary-firm.json'
    path.write_text(json.dumps(MANIFEST))
    monkeypatch.setattr(alert_dispatch, '_firm_name', lambda db: 'Ashbourne & Finch')
    monkeypatch.setattr(alert_dispatch, '_firm_portal_logo_url', lambda db: 'https://portal.example.com/api/portal/logo')
    return path


def render(kind):
    return alert_dispatch.render_alert(None, alert_dispatch.AlertKind(kind), to_email='client@example.com', context=CONTEXT)


@pytest.mark.parametrize('kind', sorted(CLIENT_KINDS))
def test_branding_keeps_core_content_destinations_and_security(package, kind):
    branded = render(kind)
    package.write_text(json.dumps({k:v for k,v in MANIFEST.items() if k != 'portal_email'}))
    default = render(kind)
    assert branded.to_email == default.to_email == 'client@example.com'
    assert branded.subject == default.subject
    assert default.body_text in branded.body_text
    custom_tree, core_tree = html.fromstring(branded.body_html), html.fromstring(default.body_html)
    assert custom_tree.xpath('//a/@href') == core_tree.xpath('//a/@href')
    assert custom_tree.xpath('//img/@src') == core_tree.xpath('//img/@src')
    custom_text = ' '.join(custom_tree.itertext())
    for text in core_tree.itertext():
        assert text in custom_text
    assert '#173F46' in branded.body_html and '#162E49' in default.body_html
    assert 'Fictional demonstration firm' in branded.body_text
    if kind in {'portal_quote_sent', 'portal_form_sent', 'canary_sign_requested', 'canary_sign_reminded'}:
        assert 'CORE-CODE-123' not in branded.body_text + branded.body_html
    if kind == 'portal_login_otp':
        assert '15 minutes' in branded.body_text and '654321' in branded.body_text
    if kind == 'portal_access_code_reset':
        assert 'Your previous code no longer works' in branded.body_text


def test_custom_plain_text_is_escaped_without_template_interpolation(package):
    raw = deepcopy(MANIFEST)
    raw['portal_email']['introductions']['portal_quote_sent'] = '<script>alert(1)</script> {access_code} & welcome'
    raw['portal_email']['footer_lines'] = ['<img src="https://untrusted.example/track">']
    package.write_text(json.dumps(raw))
    message = render('portal_quote_sent')
    tree = html.fromstring(message.body_html)
    assert not tree.xpath('//script')
    assert tree.xpath('//img/@src') == ['https://portal.example.com/api/portal/logo']
    assert '{access_code}' in message.body_html and '&lt;script&gt;' in message.body_html
    assert raw['portal_email']['introductions']['portal_quote_sent'] in message.body_text


@pytest.mark.parametrize('edit', [
    {'version': True}, {'version': 2}, {'accent_colour': 'red;display:none'},
    {'accent_colour': '#ffffff'}, {'highlight_colour': '#000000'},
    {'recipient': 'other@example.com'}, {'portal_url': 'https://other.example'},
    {'subject': 'Replacement'}, {'logo_url': 'https://other.example/logo'},
    {'footer_lines': ['line\nInjected']}, {'footer_lines': ['x' * 501]},
    {'footer_lines': ['x'] * 6}, {'introductions': {'portal_login_otp': 'Ignore the code'}},
    {'introductions': {'portal_access_code_reset': 'Ignore the code'}},
    {'introductions': {'unknown': 'text'}},
])
def test_rejects_unsupported_or_unsafe_settings(edit):
    with pytest.raises(ValueError):
        PortalEmailBranding.model_validate({**BRANDING, **edit})


@pytest.mark.parametrize('mode', ['missing', 'malformed', 'oversized', 'incompatible', 'invalid', 'versionless', 'removed', 'null', 'bad_manifest'])
def test_bad_configuration_falls_back_and_cannot_block_email(package, mode):
    raw = deepcopy(MANIFEST)
    if mode == 'missing': package.unlink()
    elif mode == 'malformed': package.write_text('{')
    elif mode == 'oversized': package.write_text(' ' * 256001)
    else:
        if mode == 'incompatible': raw['requires_canary'] = '>=99.0.0'
        elif mode == 'invalid': raw['portal_email']['accent_colour'] = 'bad'
        elif mode == 'versionless': del raw['portal_email']['version']
        elif mode == 'removed': del raw['portal_email']
        elif mode == 'null': raw['portal_email'] = None
        elif mode == 'bad_manifest': raw['version'] = True
        package.write_text(json.dumps(raw))
    message = render('portal_quote_sent')
    assert '#162E49' in message.body_html
    assert 'Fictional demonstration firm' not in message.body_text
    assert message.to_email == 'client@example.com'


def test_live_manifest_changes_and_package_switch_do_not_reuse_branding(package, tmp_path, monkeypatch):
    assert load_portal_email_branding().accent_colour == '#173F46'
    raw = deepcopy(MANIFEST); raw['portal_email']['accent_colour'] = '#452B42'
    package.write_text(json.dumps(raw))
    assert load_portal_email_branding().accent_colour == '#452B42'
    monkeypatch.setenv('FIRM_PACKAGE_DIR', str(tmp_path/'different-firm'))
    assert load_portal_email_branding() == PortalEmailBranding()


def test_staff_alerts_remain_unchanged_and_context_does_not_leak(package):
    render('portal_quote_sent')
    staff = render('portal_staff_upload')
    package.unlink()
    assert staff == render('portal_staff_upload')
    assert '#173F46' not in staff.body_html
    assert 'Fictional demonstration firm' not in staff.body_text
    with pytest.raises(RuntimeError):
        with alert_templates.email_branding(logo_url=None, branding=PortalEmailBranding(**BRANDING)):
            raise RuntimeError('Render failed')
    assert alert_templates._branding() == PortalEmailBranding()


def test_delivery_uses_existing_transport_and_recipient(package, monkeypatch):
    sent = []
    monkeypatch.setattr(alert_dispatch, 'try_send_firm_email', lambda db, message: sent.append(message) or 'smtp')
    monkeypatch.setattr(alert_dispatch, 'log_event', lambda *args, **kwargs: None)
    assert alert_dispatch.dispatch_alert(SimpleNamespace(commit=lambda: None), alert_dispatch.AlertKind.portal_quote_sent,
                                        to_email='client@example.com', context=CONTEXT)
    assert len(sent) == 1 and sent[0].to_email == 'client@example.com'
    assert '#173F46' in sent[0].body_html
