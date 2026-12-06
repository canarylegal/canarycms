"""SQLAlchemy models - case_matter domain."""
from __future__ import annotations

import enum
import uuid
from decimal import Decimal
from datetime import date, datetime, time

from sqlalchemy import (
    BigInteger,
    Boolean,
    Date,
    DateTime,
    Float,
    LargeBinary,
    Time,
    Enum,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base

class MatterHeadType(Base):
    __tablename__ = "matter_head_type"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(200), nullable=False, unique=True)
    # When True, non-admin pickers hide this head; cases may still reference it. Admins toggle per firm.
    is_hidden: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)

class MatterSubType(Base):
    __tablename__ = "matter_sub_type"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    head_type_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("matter_head_type.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    prefix: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Default for new matters of this sub-type (per-matter case.portal_enabled remains the override).
    portal_enabled_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)

class MatterSubTypeMenu(Base):
    __tablename__ = "matter_sub_type_menu"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    sub_type_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("matter_sub_type.id", ondelete="RESTRICT"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)

class CaseStatus(str, enum.Enum):
    open = "open"
    closed = "closed"
    archived = "archived"
    quote = "quote"
    quote_closed = "quote_closed"
    post_completion = "post_completion"

class CaseLockMode(str, enum.Enum):
    none = "none"
    open_by_default = "open_by_default"
    allow_list = "allow_list"

class CaseAccessMode(str, enum.Enum):
    allow = "allow"
    deny = "deny"

class MatterContactTypeConfig(Base):
    """Admin-configurable labels for matter contact type slugs on ``case_contact.matter_contact_type``."""

    __tablename__ = "matter_contact_type_config"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    slug: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    label: Mapped[str] = mapped_column(String(200), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_system: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

class Case(Base):
    __tablename__ = "case"
    __table_args__ = (
        Index('ix_case_menu_created', 'created_at', 'id'),
        Index('ix_case_menu_status', 'status', 'created_at', 'id'),
        Index('ix_case_menu_fee_earner', 'fee_earner_user_id', 'created_at', 'id'),
        UniqueConstraint("created_by", "creation_key", name="uq_case_creation_key"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    case_number: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    # Matter description
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    # Client name(s) denormalized for the main menu; snapshots still live in case_contact.
    client_name: Mapped[str | None] = mapped_column(String(300), nullable=True)
    fee_earner_user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("user.id"), nullable=False)
    status: Mapped[CaseStatus] = mapped_column(Enum(CaseStatus, name="case_status"), nullable=False, default=CaseStatus.open)
    practice_area: Mapped[str | None] = mapped_column(String(200), nullable=True)
    matter_head_type_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("matter_head_type.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    matter_sub_type_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("matter_sub_type.id", ondelete="SET NULL"),
        nullable=True,
    )
    # Detach-safe labels: survive firm catalogue wipe; used to restore FKs on reattach.
    matter_head_type_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    matter_sub_type_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("user.id"), nullable=False)
    creation_key: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    creation_fingerprint: Mapped[str | None] = mapped_column(String(64), nullable=True)
    is_locked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    lock_mode: Mapped[CaseLockMode] = mapped_column(
        Enum(CaseLockMode, name="case_lock_mode"),
        nullable=False,
        default=CaseLockMode.open_by_default,
    )
    source_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("case_source.id", ondelete="SET NULL"), nullable=True, index=True
    )
    portal_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)

class CaseSource(Base):
    """Referral / work source labels (Quotes page Sources database)."""

    __tablename__ = "case_source"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(200), unique=True, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_system: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)

class CaseQuoteSnapshot(Base):
    """Stored quote line amounts at compose time (for Finance auto-fill)."""

    __tablename__ = "case_quote_snapshot"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("case.id", ondelete="CASCADE"), nullable=False, index=True
    )
    file_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("file.id", ondelete="SET NULL"), nullable=True
    )
    quote_lines: Mapped[list] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)

class CaseReferenceCounter(Base):
    __tablename__ = "case_reference_counter"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    next_value: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

class CasePropertyDetails(Base):
    """Per-case Property menu data (UK or free-form address + title numbers). Payload is JSON."""

    __tablename__ = "case_property_details"

    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("case.id", ondelete="CASCADE"), primary_key=True
    )
    payload: Mapped[dict] = mapped_column(JSONB, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)

class UserTeamMember(Base):
    """Staff a fee earner wants added as support when a matter is opened in their name."""

    __tablename__ = "user_team_member"
    __table_args__ = (
        UniqueConstraint("owner_user_id", "member_user_id", name="uq_user_team_member"),
        UniqueConstraint("owner_user_id", "position", name="uq_user_team_position"),
    )

    owner_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("user.id", ondelete="CASCADE"), primary_key=True
    )
    member_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("user.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=1)


class CaseSupportMember(Base):
    """Support staff stored on a matter. Independent of the fee earner's current team."""

    __tablename__ = "case_support_member"
    __table_args__ = (
        UniqueConstraint("case_id", "user_id", name="uq_case_support_member"),
        UniqueConstraint("case_id", "position", name="uq_case_support_position"),
    )

    case_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("case.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("user.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=1)


class CaseAccessRule(Base):
    __tablename__ = "case_access_rule"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    case_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("case.id"), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("user.id"), nullable=False)
    mode: Mapped[CaseAccessMode] = mapped_column(Enum(CaseAccessMode, name="case_access_mode"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=datetime.utcnow)
