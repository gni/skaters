import sqlalchemy as sa
from sqlalchemy import (
    Column,
)

from app.shared.db.base import Base


class SecurityAuditEvent(Base):
    __tablename__ = "security_audit_events"
    __table_args__ = ({"schema": "admin"},)

    id = Column(sa.String(32), primary_key=True)
    occurred_at = Column(
        sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
    )
    action = Column(sa.String(48), nullable=False)
    request_id = Column(sa.String(32), nullable=False)
    actor_id = Column(sa.BigInteger)
    target_id = Column(sa.BigInteger)
