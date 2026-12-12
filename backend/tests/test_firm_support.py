"""Declarative Support contract, cache withdrawal and exact routing."""
import json
from copy import deepcopy
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.firm_support import Support, configuration
from app.models import FirmSettings
from app.routers import support

MANIFEST = {
    'version': 1, 'package_id': 'example-firm', 'package_version': '1.0.0',
    'requires_canary': '>=2.0.0 <3.0.0',
    'support': {'version': 1, 'provider': 'Example Partner',
        'contact': {'email': 'help@example.com', 'url': 'https://help.example.com'},
        'actions': [
            {'id': 'ticket', 'label': 'Ask for help', 'type': 'email', 'recipient': 'help@example.com'},
            {'id': 'bug', 'label': 'Report a bug', 'type': 'email', 'category': 'bug', 'recipient': 'bugs@example.com'},
            {'id': 'portal', 'label': 'Helpdesk', 'type': 'link', 'url': 'https://help.example.com/tickets'},
        ]},
}

@pytest.fixture
def package(tmp_path, monkeypatch):
    monkeypatch.setenv('FIRM_PACKAGE_DIR', str(tmp_path))
    monkeypatch.setenv('CANARY_PRODUCT_VERSION', '2.0.0')
    path = tmp_path / 'canary-firm.json'
    path.write_text(json.dumps(MANIFEST))
    return path

@pytest.fixture
def support_db():
    engine = create_engine('sqlite:///:memory:')
    FirmSettings.__table__.create(engine)
    with Session(engine) as db:
        db.add(FirmSettings(id=1, brand_support_inbox='legacy@example.com'))
        db.commit()
        yield db
    engine.dispose()


def payload(db, **overrides):
    return support.SupportTicketIn(**{
        'action_id': 'bug', 'revision': configuration(db)[0].revision,
        'subject': 'Example issue', 'message': 'Synthetic test details', 'urgency': 3,
        **overrides,
    })


def test_current_package_resolves_and_retains_only_contacts(package, support_db):
    config, identity = configuration(support_db)
    assert identity == 'example-firm' and config.state == 'available'
    assert len(config.actions) == 3 and len(config.revision) == 64
    firm = support_db.get(FirmSettings, 1)
    cached = json.loads(firm.support_contact_cache_json)
    assert set(cached) == {'source', 'package_id', 'provider', 'contact'}
    assert 'bugs@example.com' not in firm.support_contact_cache_json
    assert firm.brand_support_inbox == 'legacy@example.com'


@pytest.mark.parametrize('change', ['missing', 'malformed', 'incompatible', 'unknown_version'])
def test_unavailable_package_retains_contact_not_actions(package, support_db, change):
    old = payload(support_db)
    raw = deepcopy(MANIFEST)
    if change == 'missing': package.unlink()
    elif change == 'malformed': package.write_text('{')
    else:
        if change == 'incompatible': raw['requires_canary'] = '>=99.0.0'
        else: raw['support']['version'] = 2
        package.write_text(json.dumps(raw))
    view, _ = configuration(support_db)
    assert view.state == 'unavailable' and view.contact.email == 'help@example.com'
    assert view.actions == [] and view.revision == ''
    with pytest.raises(HTTPException) as exc:
        support.submit_support_ticket(old, SimpleNamespace(), support_db)
    assert exc.value.status_code == 409


def test_explicit_removal_clears_fallback(package, support_db):
    configuration(support_db)
    raw = deepcopy(MANIFEST); del raw['support']
    package.write_text(json.dumps(raw))
    assert configuration(support_db)[0].state == 'unconfigured'
    package.unlink()
    assert configuration(support_db)[0].state == 'unconfigured'
    assert support_db.get(FirmSettings, 1).support_contact_cache_json is None


def test_other_package_path_does_not_inherit_contact(package, support_db, tmp_path, monkeypatch):
    configuration(support_db)
    monkeypatch.setenv('FIRM_PACKAGE_DIR', str(tmp_path / 'another-firm'))
    assert configuration(support_db)[0].state == 'unconfigured'


def test_no_package_or_legacy_inbox_does_not_enable_support(package, support_db, monkeypatch):
    package.unlink()
    monkeypatch.setenv('CANARY_SUPPORT_INBOX', 'old@example.com')
    assert configuration(support_db)[0].state == 'unconfigured'


@pytest.mark.parametrize('url', ['http://help.example.com', 'javascript:alert(1)', 'https://user:pass@example.com', 'https://help.example.com/\nheader', 'https://help.example.com:99999'])
def test_rejects_unsafe_urls(url):
    raw = deepcopy(MANIFEST['support']); raw['actions'][2]['url'] = url
    with pytest.raises(ValueError): Support.model_validate(raw)


@pytest.mark.parametrize('edit', ['duplicate', 'recipient_on_link', 'url_on_email', 'future', 'boolean_version'])
def test_contract_rejects_ambiguous_or_unknown_fields(edit):
    raw = deepcopy(MANIFEST['support'])
    if edit == 'duplicate': raw['actions'][1]['id'] = 'ticket'
    elif edit == 'recipient_on_link': raw['actions'][2]['recipient'] = 'bad@example.com'
    elif edit == 'url_on_email': raw['actions'][0]['url'] = 'https://example.com'
    elif edit == 'future': raw['run_command'] = 'not supported'
    else: raw['version'] = True
    with pytest.raises(ValueError): Support.model_validate(raw)


def test_ticket_uses_current_action_recipient_and_audits_package(package, support_db, monkeypatch):
    sent, audits = [], []
    monkeypatch.setattr(support, 'send_firm_email', lambda db, mail: sent.append(mail))
    monkeypatch.setattr(support, 'log_event', lambda db, **kw: audits.append(kw))
    user = SimpleNamespace(id='synthetic', email='staff@example.com', display_name='Staff', initials='ST', job_title='')
    assert support.submit_support_ticket(payload(support_db), user, support_db).ok
    assert sent[0].to_email == 'bugs@example.com'
    assert 'Bug report' in sent[0].subject
    assert audits[0]['meta']['package_id'] == 'example-firm'
    assert audits[0]['meta']['action_id'] == 'bug'


def test_changed_recipient_requires_new_review(package, support_db):
    old = payload(support_db)
    raw = deepcopy(MANIFEST); raw['support']['actions'][1]['recipient'] = 'other@example.com'
    package.write_text(json.dumps(raw))
    with pytest.raises(HTTPException) as exc: support.submit_support_ticket(old, SimpleNamespace(), support_db)
    assert exc.value.status_code == 409


@pytest.mark.parametrize('action', ['missing', 'portal'])
def test_unknown_or_link_action_cannot_send_email(package, support_db, action):
    with pytest.raises(HTTPException) as exc:
        support.submit_support_ticket(payload(support_db, action_id=action), SimpleNamespace(), support_db)
    assert exc.value.status_code == 403


def test_client_cannot_supply_recipient(package, support_db):
    with pytest.raises(ValueError): payload(support_db, recipient='other@example.com')


@pytest.mark.parametrize('error', [RuntimeError, ValueError])
def test_send_failure_is_generic_and_does_not_audit_success(package, support_db, monkeypatch, caplog, error):
    def fail(*args): raise error('SYNTHETIC-INTERNAL-TRANSPORT-DETAIL')
    monkeypatch.setattr(support, 'send_firm_email', fail)
    monkeypatch.setattr(support, 'log_event', lambda *a, **k: pytest.fail('Must not audit success'))
    user = SimpleNamespace(id='synthetic', email='staff@example.com', display_name='Staff', initials='ST', job_title='')
    with pytest.raises(HTTPException) as exc: support.submit_support_ticket(payload(support_db), user, support_db)
    assert exc.value.status_code == 503
    assert 'SYNTHETIC-INTERNAL' not in exc.value.detail
    assert 'SYNTHETIC-INTERNAL' in caplog.text


def test_migration_preserves_existing_firm_values():
    """Exercise the additive migration against the previous schema shape."""
    import importlib.util
    from pathlib import Path
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import text
    path = Path(__file__).parents[1] / 'alembic/versions/fej0_firm_support_contact.py'
    spec = importlib.util.spec_from_file_location('support_migration', path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    engine = create_engine('sqlite:///:memory:')
    with engine.begin() as conn:
        conn.execute(text('CREATE TABLE firm_settings (id INTEGER PRIMARY KEY, brand_support_inbox TEXT, name TEXT)'))
        conn.execute(text("INSERT INTO firm_settings VALUES (1, 'old@example.com', 'Existing Firm')"))
        with Operations.context(MigrationContext.configure(conn)):
            module.upgrade()
        assert conn.execute(text('SELECT id, brand_support_inbox, name, support_contact_cache_json FROM firm_settings')).one() == (1, 'old@example.com', 'Existing Firm', None)
    engine.dispose()


def test_replacement_package_with_invalid_support_clears_former_provider(package, support_db):
    configuration(support_db)
    raw = deepcopy(MANIFEST)
    raw['package_id'] = 'different-firm'
    raw['support']['version'] = 99
    package.write_text(json.dumps(raw))
    assert configuration(support_db)[0].state == 'unconfigured'
    package.unlink()
    assert configuration(support_db)[0].state == 'unconfigured'
