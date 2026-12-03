from sqlalchemy import (
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
)

from sqlalchemy import Uuid

from app.shared.db.base import Base


class MeetupSpot(Base):
    __tablename__ = "meetup_spots"
    owner_uuid = Column(Uuid(), nullable=False)
    friend_uuid = Column(Uuid(), nullable=False)
    __table_args__ = ({"schema": "meetups"},)
    owner_id = Column(
        Integer, ForeignKey("users.users.id", ondelete="CASCADE"), primary_key=True
    )
    friend_id = Column(
        Integer, ForeignKey("users.users.id", ondelete="CASCADE"), primary_key=True
    )
    latitude = Column(Float, nullable=False)
    longitude = Column(Float, nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False, index=True)
