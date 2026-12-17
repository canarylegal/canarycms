"""First administrator creation must make bundled templates usable without restart."""
import pytest
from sqlalchemy import select

from app import file_storage, precedent_bootstrap
from app.auth_principal import AuthPrincipal
from app.models import File, Precedent, User, UserPermissionCategory, UserRole
from app.routers.admin_users import create_user, update_user
from app.schemas import AdminUserCreate, AdminUserUpdate
from tests.ledger_test_helpers import ledger_test_session

REFERENCES = {
    'BLANK_EMAIL', 'BLANK_LETTER', 'COMPLETION_STATEMENT',
    'INVOICE_TEMPLATE', 'QUOTE_EMAIL', 'QUOTE_TEMPLATE',
}
OPERATOR = AuthPrincipal(is_master_recovery=True, user=None)


@pytest.fixture
def setup(monkeypatch, tmp_path):
    db = ledger_test_session()
    monkeypatch.setattr(file_storage, 'FILES_ROOT', tmp_path)
    category = UserPermissionCategory(name='Staff', perm_admin=False)
    db.add(category)
    db.commit()
    yield db, category, tmp_path
    db.close()


def create(db, category, **changes):
    values = dict(email='first@example.com', password='Strong-test-password-21!',
                  display_name='First Admin', initials='FA', role=UserRole.admin,
                  permission_category_id=category.id)
    values.update(changes)
    return create_user(AdminUserCreate(**values), OPERATOR, db)


def refs(db):
    return {p.reference: p.id for p in db.scalars(select(Precedent))}


@pytest.mark.parametrize('category_admin', [False, True])
def test_first_admin_has_all_templates_before_response(setup, category_admin):
    db, category, root = setup
    category.perm_admin = category_admin
    db.commit()
    user = create(db, category, role=UserRole.user if category_admin else UserRole.admin)
    assert set(refs(db)) == REFERENCES
    files = list(db.scalars(select(File)))
    assert len(files) == 6
    assert all(f.owner_id == user.id and (root / f.storage_path).is_file() for f in files)


@pytest.mark.parametrize('kind', ['ordinary', 'inactive'])
def test_first_admin_promotion_or_activation_initializes_templates(setup, kind):
    db, category, _ = setup
    user = create(db, category, role=UserRole.user if kind == 'ordinary' else UserRole.admin,
                  is_active=kind != 'inactive')
    assert refs(db) == {}
    payload = AdminUserUpdate(role=UserRole.admin) if kind == 'ordinary' else AdminUserUpdate(is_active=True)
    update_user(user.id, payload, OPERATOR, db)
    assert set(refs(db)) == REFERENCES


def test_later_admin_and_startup_preserve_existing_template_edits(setup):
    db, category, root = setup
    create(db, category)
    before = refs(db)
    template = db.scalar(select(Precedent).where(Precedent.reference == 'BLANK_LETTER'))
    template.name = 'Firm edited letter'
    file = db.get(File, template.file_id)
    path = root / file.storage_path
    path.write_bytes(b'Firm edited document')
    db.commit()
    create(db, category, email='second@example.com', initials='SA')
    precedent_bootstrap.sync_missing_global_precedents_from_seed(db)
    assert refs(db) == before
    assert template.name == 'Firm edited letter'
    assert path.read_bytes() == b'Firm edited document'
    assert len(list(db.scalars(select(File)))) == 6


def test_failed_seed_rolls_back_account_and_partial_files(setup, monkeypatch):
    db, category, root = setup
    copy = precedent_bootstrap.shutil.copy2
    calls = 0

    def failing_copy(src, dst):
        nonlocal calls
        calls += 1
        copy(src, dst)
        if calls == 2:
            raise OSError('simulated full disk')

    monkeypatch.setattr(precedent_bootstrap.shutil, 'copy2', failing_copy)
    with pytest.raises(OSError, match='simulated full disk'):
        create(db, category)
    assert list(db.scalars(select(User))) == []
    assert refs(db) == {}
    assert list(db.scalars(select(File))) == []
    assert not [p for p in root.rglob('*') if p.is_file()]
    monkeypatch.setattr(precedent_bootstrap.shutil, 'copy2', copy)
    create(db, category)
    assert set(refs(db)) == REFERENCES


def test_commit_failure_removes_seed_files_and_rolls_back_user(setup, monkeypatch):
    db, category, root = setup
    def fail_commit():
        raise RuntimeError('simulated commit failure')
    monkeypatch.setattr(db, 'commit', fail_commit)
    with pytest.raises(RuntimeError, match='simulated commit failure'):
        create(db, category)
    assert list(db.scalars(select(User))) == []
    assert refs(db) == {}
    assert list(db.scalars(select(File))) == []
    assert not [p for p in root.rglob('*') if p.is_file()]
