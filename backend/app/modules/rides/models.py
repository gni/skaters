from sqlalchemy import (
    JSON,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    Uuid,
)

from sqlalchemy.ext.hybrid import hybrid_property

from app.modules.rides.encryption import decrypt_path, encrypt_path
from app.shared.db.base import Base


class DeletedRideKey(Base):
    """Retain only the retry identity, never the deleted ride's contents."""

    __tablename__ = 'deleted_ride_keys'
    user_uuid = Column(Uuid(), ForeignKey('users.users.stable_id', ondelete='CASCADE'), primary_key=True)
    client_ride_id = Column(String(36), primary_key=True)
    __table_args__ = {'schema': 'rides'}


class FreeRide(Base):
    __tablename__ = "free_rides"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.users.id"), nullable=False)
    user_uuid = Column(Uuid(), nullable=False)
    title = Column(String, nullable=True)
    start_time = Column(DateTime(timezone=True), nullable=False)
    end_time = Column(DateTime(timezone=True), nullable=False)
    duration_seconds = Column(Integer, nullable=False)
    distance_meters = Column(Float, nullable=False)
    average_speed_kmh = Column(Float, nullable=False)
    stored_path = Column("path_data", JSON, nullable=False)
    client_ride_id = Column(String(36), nullable=True)

    @hybrid_property
    def path_data(self):
        return decrypt_path(self.stored_path, self.user_uuid, self.id)

    @path_data.inplace.expression
    @classmethod
    def _path_expression(cls):
        return cls.stored_path

    @path_data.inplace.setter
    def _set_path(self, value):
        self.stored_path = encrypt_path(value, self.user_uuid, self.id)

    __table_args__ = (
        Index("ix_free_rides_user_id_id", "user_id", "id"),
        Index("ix_free_rides_user_uuid_id", "user_uuid", "id"),
        Index("ux_free_rides_user_uuid_client_ride_id", "user_uuid", "client_ride_id", unique=True),
        UniqueConstraint(
            "user_id", "client_ride_id", name="uq_free_rides_user_client_ride_id"
        ),
        {"schema": "rides"},
    )
