import enum
from datetime import UTC, datetime

from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    Index,
    String,
    UniqueConstraint,
)
from sqlalchemy import Enum as SQLEnum

from sqlalchemy import Uuid

from app.shared.db.base import Base


class FriendshipStatus(enum.Enum):
    pending = "pending"
    accepted = "accepted"
    declined = "declined"


class Friendship(Base):
    __tablename__ = "friendships"
    requester_uuid = Column(Uuid(), nullable=False)
    addressee_uuid = Column(Uuid(), nullable=False)
    id = Column(Integer, primary_key=True, index=True)
    requester_id = Column(Integer, ForeignKey("users.users.id"), nullable=False)
    addressee_id = Column(Integer, ForeignKey("users.users.id"), nullable=False)
    status = Column(SQLEnum(FriendshipStatus, schema="friends"), default=FriendshipStatus.pending)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))
    __table_args__ = (
        UniqueConstraint("requester_id", "addressee_id", name="uq_friendship"),
        {"schema": "friends"},
    )


class UserBlock(Base):
    __tablename__ = "user_blocks"
    blocker_uuid = Column(Uuid(), nullable=False)
    blocked_uuid = Column(Uuid(), nullable=False)
    blocker_id = Column(
        Integer, ForeignKey("users.users.id", ondelete="CASCADE"), primary_key=True
    )
    blocked_id = Column(
        Integer,
        ForeignKey("users.users.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    )
    __table_args__ = (
        CheckConstraint("blocker_id <> blocked_id", name="ck_user_blocks_no_self"),
        {"schema": "friends"},
    )


class AccountAbuseReport(Base):
    __tablename__ = 'account_abuse_reports'

    id = Column(Integer, primary_key=True)
    reporter_id = Column(Integer, ForeignKey('users.users.id', ondelete='CASCADE'), nullable=False)
    reporter_uuid = Column(Uuid(), nullable=False)
    target_id = Column(Integer, ForeignKey('users.users.id', ondelete='CASCADE'), nullable=False)
    target_uuid = Column(Uuid(), nullable=False)
    category = Column(String(24), nullable=False)
    note = Column(String(500), nullable=True)
    reported_username = Column(String(200), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(UTC))

    __table_args__ = (
        CheckConstraint('reporter_id <> target_id AND reporter_uuid <> target_uuid', name='ck_account_reports_no_self'),
        CheckConstraint("category IN ('abusive_username', 'friend_request_spam')", name='ck_account_reports_category'),
        Index('ux_account_reports_pair', 'reporter_uuid', 'target_uuid', unique=True),
        Index('ix_account_reports_reporter', 'reporter_id'),
        Index('ix_account_reports_target', 'target_id'),
        {'schema': 'friends', 'sqlite_autoincrement': True},
    )
