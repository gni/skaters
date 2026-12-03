import enum
from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    FetchedValue,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Uuid,
)
from sqlalchemy import Enum as SQLEnum
from sqlalchemy.orm import relationship

from app.shared.db.base import Base


class SkateparkStatus(enum.Enum):
    pending = "pending"
    verified = "verified"


class Skatepark(Base):
    __tablename__ = "skateparks"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, index=True, nullable=False)
    country_code = Column(String(2), nullable=True, index=True)
    latitude = Column(Float, nullable=False)
    longitude = Column(Float, nullable=False)
    data_es_id = Column(String(100), nullable=True)
    official_attributes = Column(JSON(none_as_null=True), nullable=True)
    listing_state = Column(String(16), nullable=False, default='active', server_default='active')
    manual_metadata = Column(Boolean, nullable=False, default=False, server_default='false')
    status = Column(
        SQLEnum(SkateparkStatus, schema="skateparks"),
        nullable=False,
        default=SkateparkStatus.pending,
        server_default=SkateparkStatus.pending.value,
    )
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))
    created_by_user_id = Column(Integer, ForeignKey("users.users.id"))
    created_by_user_uuid = Column(Uuid(), nullable=True)
    check_ins = relationship("CheckIn", back_populates="skatepark")
    __table_args__ = (
        CheckConstraint("listing_state IN ('active', 'closed', 'duplicate')", name='ck_skateparks_listing_state'),
        Index("ix_skateparks_status_lat_lon", "status", "latitude", "longitude"),
        Index("ux_skateparks_data_es_id", "data_es_id", unique=True),
        Index("ix_skateparks_creator_uuid_status", "created_by_user_uuid", "status"),
        CheckConstraint("(created_by_user_id IS NULL) = (created_by_user_uuid IS NULL)", name="ck_skateparks_created_by_user_uuid_presence").ddl_if(dialect="postgresql"),
        {"schema": "skateparks"},
    )


class ParkCorrectionReport(Base):
    __tablename__ = 'park_correction_reports'

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey('users.users.id', ondelete='CASCADE'), nullable=False)
    user_uuid = Column(Uuid(), nullable=False)
    park_id = Column(Integer, ForeignKey('skateparks.skateparks.id', ondelete='CASCADE'), nullable=False)
    category = Column(String(24), nullable=False)
    note = Column(String(500), nullable=True)
    suggested_name = Column(String(200), nullable=True)
    suggested_latitude = Column(Float, nullable=True)
    suggested_longitude = Column(Float, nullable=True)
    park_snapshot = Column(JSON, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)

    __table_args__ = (
        Index('ux_park_corrections_owner_park', 'user_uuid', 'park_id', unique=True),
        Index('ix_park_corrections_user_id', 'user_id'),
        Index('ix_park_corrections_park_id', 'park_id'),
        Index('ix_park_corrections_expiry', 'expires_at'),
        CheckConstraint("category IN ('closed_or_demolished', 'wrong_location', 'wrong_name', 'duplicate')", name='ck_park_corrections_category'),
        CheckConstraint('(suggested_latitude IS NULL) = (suggested_longitude IS NULL)', name='ck_park_corrections_coordinate_pair'),
        CheckConstraint('suggested_latitude IS NULL OR (suggested_latitude BETWEEN -90 AND 90 AND suggested_longitude BETWEEN -180 AND 180)', name='ck_park_corrections_coordinate_bounds'),
        CheckConstraint("suggested_name IS NULL OR category = 'wrong_name'", name='ck_park_corrections_name_category'),
        CheckConstraint("suggested_latitude IS NULL OR category = 'wrong_location'", name='ck_park_corrections_location_category'),
        CheckConstraint('expires_at > created_at', name='ck_park_corrections_expiry'),
        {'schema': 'skateparks', 'sqlite_autoincrement': True},
    )


class ParkConditionReport(Base):
    __tablename__ = "park_condition_reports"

    user_uuid = Column(Uuid(), primary_key=True)
    user_id = Column(Integer, ForeignKey("users.users.id", ondelete="CASCADE"), nullable=False)
    park_id = Column(Integer, ForeignKey("skateparks.skateparks.id", ondelete="CASCADE"), primary_key=True)
    category = Column(String(16), primary_key=True)
    observation = Column(String(24), nullable=False)
    observed_at = Column(DateTime(timezone=True), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)

    __table_args__ = (
        Index("ix_park_conditions_park_expiry", "park_id", "expires_at"),
        Index("ix_park_conditions_user_id", "user_id"),
        Index("ix_park_conditions_expiry", "expires_at"),
        CheckConstraint(
            "(category = 'surface' AND observation IN ('dry', 'damp', 'wet')) OR "
            "(category = 'attendance' AND observation IN ('quiet', 'moderate', 'busy')) OR "
            "(category = 'equipment' AND observation IN ('no-visible-damage', 'damaged')) OR "
            "(category = 'access' AND observation IN ('open', 'closed'))",
            name="ck_park_conditions_observation",
        ),
        CheckConstraint("expires_at > observed_at", name="ck_park_conditions_expiry"),
        {"schema": "skateparks"},
    )


class FavoritePark(Base):
    __tablename__ = "favorite_parks"
    __table_args__ = (
        Index("ux_favorite_parks_user_uuid_park", "user_uuid", "park_id", unique=True),
        {"schema": "skateparks"},
    )
    user_uuid = Column(Uuid(), nullable=False)

    user_id = Column(
        Integer, ForeignKey("users.users.id", ondelete="CASCADE"), primary_key=True
    )
    park_id = Column(
        Integer,
        ForeignKey("skateparks.skateparks.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    )


class LogbookVisit(Base):
    __tablename__ = "logbook_visits"
    user_uuid = Column(Uuid(), nullable=False)
    user_id = Column(
        Integer, ForeignKey("users.users.id", ondelete="CASCADE"), primary_key=True
    )
    skatepark_id = Column(
        Integer, ForeignKey("skateparks.skateparks.id", ondelete="CASCADE"), primary_key=True
    )
    visit_count = Column(Integer, nullable=False)
    first_visit = Column(DateTime(timezone=True))
    last_visit = Column(DateTime(timezone=True))
    __table_args__ = (
        Index("ix_logbook_visits_page", user_id, last_visit.desc(), skatepark_id),
        Index("ix_logbook_visits_uuid_page", user_uuid, last_visit.desc(), skatepark_id),
        Index("ux_logbook_visits_user_uuid_park", user_uuid, skatepark_id, unique=True),
        CheckConstraint(
            "visit_count > 0 AND (first_visit IS NULL OR last_visit IS NULL OR first_visit <= last_visit)",
            name="ck_logbook_visits_bounds",
        ).ddl_if(dialect="postgresql"),
        {"schema": "skateparks"},
    )


class CheckIn(Base):
    __tablename__ = "check_ins"
    id = Column(Integer, primary_key=True, index=True)
    stable_id = Column(Uuid(), nullable=False, default=uuid4, server_default=FetchedValue())
    user_id = Column(Integer, ForeignKey("users.users.id"), nullable=False)
    user_uuid = Column(Uuid(), nullable=False)
    skatepark_id = Column(Integer, ForeignKey("skateparks.skateparks.id"), nullable=False)
    timestamp = Column(DateTime(timezone=True), default=lambda: datetime.now(UTC))
    skatepark = relationship("Skatepark", back_populates="check_ins")
    __table_args__ = (
        Index("ix_check_ins_user_park", "user_id", "skatepark_id"),
        Index("ux_check_ins_stable_id", "stable_id", unique=True),
        Index("ix_check_ins_user_uuid_park", "user_uuid", "skatepark_id"),
        {"schema": "skateparks"},
    )
