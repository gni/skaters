from datetime import UTC, datetime, timedelta

from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
)

from sqlalchemy import Uuid

from app.shared.db.base import Base


class LocationShare(Base):
    __tablename__ = "location_shares"
    sharer_uuid = Column(Uuid(), nullable=False)
    viewer_uuid = Column(Uuid(), nullable=False)
    id = Column(Integer, primary_key=True, index=True)
    sharer_id = Column(Integer, ForeignKey("users.users.id"), nullable=False)
    viewer_id = Column(Integer, ForeignKey("users.users.id"), nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))
    expires_at = Column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC) + timedelta(hours=1)
    )
    __table_args__ = (
        UniqueConstraint("sharer_id", "viewer_id", name="uq_location_share"),
        {"schema": "location"},
    )


class ShareRevision(Base):
    __tablename__ = "share_revisions"
    owner_uuid = Column(Uuid(), nullable=False)
    recipient_uuid = Column(Uuid(), nullable=False)
    owner_id = Column(
        Integer, ForeignKey("users.users.id", ondelete="CASCADE"), primary_key=True
    )
    recipient_id = Column(
        Integer,
        ForeignKey("users.users.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    )
    kind = Column(String(16), primary_key=True)
    revision = Column(String(32), nullable=False)
    __table_args__ = (
        CheckConstraint(
            "kind IN ('location', 'meetup')", name="ck_share_revisions_kind"
        ),
        {"schema": "location"},
    )
