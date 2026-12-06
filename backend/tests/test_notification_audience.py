"""Portal alerts follow the fee earner's audience and each person's channel."""

import uuid

from sqlalchemy import JSON, create_engine, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import sessionmaker

from app.models import (
    Case,
    CaseNotificationAudience,
    CaseSupportMember,
    StaffAppNotification,
    User,
    UserRole,
)
from app.portal_notifications import deliver_staff_alert, list_portal_staff_recipient_users
from app.alert_dispatch import AlertKind


def _session(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'notify.db'}")
    tables = [
        model.__table__
        for model in (User, Case, CaseSupportMember, CaseNotificationAudience, StaffAppNotification)
    ]
    swapped = [(column, column.type) for table in tables for column in table.columns if isinstance(column.type, JSONB)]
    try:
        for column, _ in swapped:
            column.type = JSON()
        from app.db import Base

        Base.metadata.create_all(engine, tables=tables)
    finally:
        for column, original in swapped:
            column.type = original
    return sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)()


def _user(db, email, name, channel="both"):
    user = User(
        email=email,
        password_hash="fixture",
        display_name=name,
        initials=name[:2].upper(),
        role=UserRole.user,
        is_active=True,
        notification_channel=channel,
    )
    db.add(user)
    db.flush()
    return user


def test_portal_audience_includes_fee_earner_support_and_process_owner(tmp_path):
    db = _session(tmp_path)
    earner = _user(db, "earner@example.com", "Earner")
    support = _user(db, "support@example.com", "Support")
    owner = _user(db, "owner@example.com", "Owner")
    case = Case(case_number="000501", title="Sale", fee_earner_user_id=earner.id, created_by=earner.id)
    db.add(case)
    db.flush()
    assert [user.id for user in list_portal_staff_recipient_users(db, case.id, owner.id)] == [earner.id]

    db.add(CaseSupportMember(case_id=case.id, user_id=support.id, position=1))
    db.add(
        CaseNotificationAudience(
            case_id=case.id,
            menu_key="portal",
            notify_fee_earner=True,
            notify_support=True,
            notify_process_owner=True,
        )
    )
    db.flush()
    ids = [user.id for user in list_portal_staff_recipient_users(db, case.id, owner.id)]
    assert ids == [earner.id, support.id, owner.id]
    db.close()


def test_in_app_channel_skips_email_and_email_channel_skips_the_app(tmp_path, monkeypatch):
    from app import portal_notifications as portal

    queued = []
    monkeypatch.setattr(portal, "enqueue_staff", lambda *args, **kwargs: queued.append(kwargs) or object())
    db = _session(tmp_path)
    app_user = _user(db, "app@example.com", "App", channel="in_app")
    mail_user = _user(db, "mail@example.com", "Mail", channel="email")
    case = Case(case_number="000502", title="Sale", fee_earner_user_id=app_user.id, created_by=app_user.id)
    db.add(case)
    db.flush()
    assert deliver_staff_alert(
        db,
        app_user,
        kind=AlertKind.portal_staff_upload,
        case_id=case.id,
        event_key=str(uuid.uuid4()),
        context={},
        actor_id=None,
        title="Portal",
        message="A client uploaded a file.",
    )
    assert queued == []
    assert db.scalar(select(StaffAppNotification).where(StaffAppNotification.user_id == app_user.id)) is not None

    assert deliver_staff_alert(
        db,
        mail_user,
        kind=AlertKind.portal_staff_upload,
        case_id=case.id,
        event_key=str(uuid.uuid4()),
        context={},
        actor_id=None,
        title="Portal",
        message="A client uploaded a file.",
    )
    assert len(queued) == 1
    assert db.scalar(select(StaffAppNotification).where(StaffAppNotification.user_id == mail_user.id)) is None
    db.close()


def test_invoice_and_calendar_follow_the_personal_channel(tmp_path, monkeypatch):
    from datetime import datetime, timezone

    from app.calendar_email_alert_service import process_due_calendar_notifications
    from app.models import (
        CalendarEventEmailAlertSubscription,
        CalendarEventNotificationSent,
        NotificationOutbox,
    )
    from app.staff_workflow_notifications import notify_invoice_approved
    from app import portal_notifications as portal

    queued = []
    monkeypatch.setattr(portal, "enqueue_staff", lambda *args, **kwargs: queued.append(kwargs) or object())
    db = _session(tmp_path)
    CalendarEventEmailAlertSubscription.__table__.create(db.bind)
    CalendarEventNotificationSent.__table__.create(db.bind)
    NotificationOutbox.__table__.create(db.bind)

    creator = _user(db, "creator@example.com", "Creator", channel="in_app")
    approver = _user(db, "approver@example.com", "Approver", channel="email")
    case = Case(case_number="000503", title="Sale", fee_earner_user_id=creator.id, created_by=creator.id)
    db.add(case)
    db.flush()
    notify_invoice_approved(
        db,
        case_id=case.id,
        event_key="invoice-1",
        creator_user_id=creator.id,
        actor=approver,
        invoice_number="1001",
        total_pence=15_000,
    )
    app_row = db.scalar(select(StaffAppNotification).where(StaffAppNotification.user_id == creator.id))
    assert app_row is not None
    assert app_row.title == "Invoice approved"
    assert "1001" in app_row.message
    assert queued == []

    reminded = _user(db, "reminded@example.com", "Reminded", channel="email")
    db.add(
        CalendarEventEmailAlertSubscription(
            user_id=reminded.id,
            event_key=f"r|{uuid.uuid4()}|synthetic",
            enabled=True,
            anchor_date=datetime.now(timezone.utc).date(),
            title_snapshot="Completion",
            all_day=True,
        )
    )
    db.flush()
    assert process_due_calendar_notifications(db) == 1
    assert len(queued) == 1
    assert queued[0]["kind"] == AlertKind.calendar_event_reminder
    assert db.scalar(select(StaffAppNotification).where(StaffAppNotification.user_id == reminded.id)) is None
    db.close()
