from uuid import uuid4

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    FetchedValue,
    ForeignKey,
    Index,
    Integer,
    String,
    Uuid,
    func,
)
from sqlalchemy.orm import relationship

from app.shared.db.base import Base


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        Index("ux_users_stable_id", "stable_id", unique=True),
        {"schema": "users"},
    )
    id = Column(Integer, primary_key=True, index=True)
    stable_id = Column(Uuid(), nullable=False, default=uuid4, server_default=FetchedValue())
    email = Column(String, unique=True, index=True, nullable=False)
    email_verified_at = Column(DateTime(timezone=True), nullable=True)
    terms_version = Column(String(32), nullable=True)
    terms_accepted_at = Column(DateTime(timezone=True), nullable=True)
    hashed_password = Column(String, nullable=False)
    is_active = Column(Boolean, default=True)
    is_superuser = Column(Boolean, default=False, nullable=False)
    is_youth = Column(Boolean, default=False, server_default="0", nullable=False)
    profile = relationship(
        "Profile",
        back_populates="user",
        uselist=False,
        cascade="all, delete-orphan",
        lazy="joined",
    )


class Profile(Base):
    __tablename__ = "profiles"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.users.id"), nullable=False, unique=True)
    username = Column(String, unique=True, index=True, nullable=True)
    __table_args__ = (
        Index("uq_profiles_username_lower", func.lower(username), unique=True),
        Index("ix_profiles_last_check_in_uuid", "last_check_in_uuid"),
        {"schema": "users"},
    )
    full_name = Column(String, nullable=True)
    country_code = Column(String(2), nullable=True)
    skate_cred = Column(Integer, default=0)
    level = Column(Integer, default=1)
    marker_emoji = Column(String, default="📍")
    last_submission_timestamp = Column(DateTime(timezone=True), nullable=True)
    submission_count_today = Column(Integer, default=0)
    last_check_in_id = Column(Integer, ForeignKey("skateparks.check_ins.id"), nullable=True)
    last_check_in_uuid = Column(Uuid(), nullable=True)
    check_in_cooldown_until = Column(DateTime(timezone=True), nullable=True)
    user = relationship("User", back_populates="profile")
