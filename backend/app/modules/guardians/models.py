from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Uuid,
)

from app.shared.db.base import Base


class GuardianLink(Base):
    __tablename__ = "guardian_links"
    skater_uuid = Column(Uuid(), nullable=False)
    guardian_uuid = Column(Uuid(), nullable=True)
    __table_args__ = (
        Index("ix_guardian_links_shared_check_in_uuid", "shared_check_in_uuid"),
        {"schema": "guardians"},
    )

    skater_id = Column(Integer, ForeignKey("users.users.id"), primary_key=True)
    guardian_id = Column(Integer, ForeignKey("users.users.id"), nullable=True, index=True)
    invite_digest = Column(String(64), unique=True, nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=True)
    confirmed = Column(Boolean, default=False, server_default="0", nullable=False)
    shared_check_in_id = Column(Integer, ForeignKey("skateparks.check_ins.id"), nullable=True)
    shared_check_in_uuid = Column(Uuid(), nullable=True)
