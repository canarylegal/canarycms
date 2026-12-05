import uuid
from types import SimpleNamespace

from fastapi.testclient import TestClient

from app.deps import get_db, get_portal_contact, get_portal_session
from app.main import app
from app.security import PortalSessionPayload


class FakeDb:
    def __init__(self, row):
        self.row = row
        self.committed = False

    def execute(self, _statement):
        return self

    def scalar_one_or_none(self):
        return self.row

    def add(self, _row):
        return None

    def commit(self):
        self.committed = True


def override(session: PortalSessionPayload, db: FakeDb, contact_id: uuid.UUID):
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_portal_contact] = lambda: SimpleNamespace(id=contact_id)
    app.dependency_overrides[get_portal_session] = lambda: session


def test_client_can_turn_off_one_sharing_email_immediately():
    contact_id = uuid.uuid4()
    row = SimpleNamespace(notify_files_added=True, notify_folder_shared=True, updated_at=None)
    db = FakeDb(row)
    override(PortalSessionPayload(contact_id=str(contact_id)), db, contact_id)
    try:
        client = TestClient(app)
        saved = client.patch('/portal/notification-settings', json={'notify_files_added': False})
        assert saved.status_code == 200
        assert saved.json() == {'notify_files_added': False, 'notify_folder_shared': True}
        assert row.notify_files_added is False
        assert db.committed is True
        current = client.get('/portal/notification-settings')
        assert current.json() == saved.json()
    finally:
        app.dependency_overrides.clear()


def test_preview_and_exchange_sessions_cannot_change_notification_settings():
    contact_id = uuid.uuid4()
    row = SimpleNamespace(notify_files_added=True, notify_folder_shared=True, updated_at=None)
    db = FakeDb(row)
    client = TestClient(app)
    try:
        override(PortalSessionPayload(contact_id=str(contact_id), staff_preview=True), db, contact_id)
        preview = client.patch('/portal/notification-settings', json={'notify_folder_shared': False})
        assert preview.status_code == 403
        assert row.notify_folder_shared is True
        override(PortalSessionPayload(contact_id=str(contact_id), audience='exchange'), db, contact_id)
        exchange = client.patch('/portal/notification-settings', json={'notify_folder_shared': False})
        assert exchange.status_code == 403
        assert db.committed is False
    finally:
        app.dependency_overrides.clear()
