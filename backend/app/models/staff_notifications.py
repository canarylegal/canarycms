"""Who is told about a matter menu, and the in-app copy of those alerts."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, String, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class CaseNotificationAudience(Base):
    """Fee-earner choice of who hears about one case menu (Portal, and later menus)."""

    __tablename__ = "case_notification_audience"

    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("case.id", ondelete="CASCADE"), primary_key=True
    )
    menu_key: Mapped[str] = mapped_column(String(40), primary_key=True)
    notify_fee_earner: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    notify_support: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    notify_process_owner: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class StaffAppNotification(Base):
    """In-app alert for a staff user. Email stays on the notification outbox."""

    __tablename__ = "staff_app_notification"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    case_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("case.id", ondelete="CASCADE"), nullable=True
    )
    kind: Mapped[str] = mapped_column(String(80), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    dismissed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
