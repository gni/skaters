import sqlalchemy as sa
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    false,
)

from sqlalchemy import Uuid

from app.shared.db.base import Base


class AuthSession(Base):
    __tablename__ = "auth_sessions"
    user_uuid = Column(Uuid(), nullable=False)
    __table_args__ = ({"schema": "auth"},)

    id = Column(String(64), primary_key=True)
    user_id = Column(
        Integer, ForeignKey("users.users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    expires_at = Column(DateTime(timezone=True), nullable=False, index=True)
    auth_time = Column(DateTime(timezone=True), nullable=True)
    refresh_token_hash = Column(String(64), nullable=True)
    admin_mfa_verified = Column(
        Boolean, nullable=False, default=False, server_default=false()
    )


class AdminMfa(Base):
    __tablename__ = "admin_mfa"
    user_uuid = Column(Uuid(), nullable=False)
    __table_args__ = ({"schema": "auth"},)

    user_id = Column(
        Integer, ForeignKey("users.users.id", ondelete="CASCADE"), primary_key=True
    )
    encrypted_secret = Column(String, nullable=False)
    last_used_step = Column(Integer, nullable=False)


class SpentRefreshToken(Base):
    __tablename__ = "spent_refresh_tokens"
    __table_args__ = ({"schema": "auth"},)

    session_id = Column(
        String(64), ForeignKey("auth.auth_sessions.id", ondelete="CASCADE"), primary_key=True
    )
    token_hash = Column(String(64), primary_key=True)
    spent_at = Column(DateTime(timezone=True), nullable=False)


class EmailVerificationChallenge(Base):
    __tablename__ = "email_verification_challenges"
    user_uuid = Column(Uuid(), nullable=False)
    __table_args__ = ({"schema": "auth"},)

    user_id = Column(
        Integer, ForeignKey("users.users.id", ondelete="CASCADE"), primary_key=True
    )
    email = Column(String, nullable=False)
    token_digest = Column(String(64), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    delivery_payload = Column(sa.Text, nullable=True)
    delivery_due_at = Column(DateTime(timezone=True), nullable=True)
    delivery_attempts = Column(sa.Integer, nullable=True)


class EmailChangeChallenge(Base):
    __tablename__ = 'email_change_challenges'
    __table_args__ = ({'schema': 'auth'},)

    user_id = Column(Integer, ForeignKey('users.users.id', ondelete='CASCADE'), primary_key=True)
    user_uuid = Column(Uuid(), nullable=False)
    session_id = Column(String(64), ForeignKey('auth.auth_sessions.id', ondelete='CASCADE'), nullable=False, index=True)
    original_email = Column(String, nullable=False)
    email = Column(String, nullable=False)
    token_digest = Column(String(64), nullable=False, unique=True)
    expires_at = Column(DateTime(timezone=True), nullable=False, index=True)
    delivery_payload = Column(sa.Text, nullable=True)
    delivery_due_at = Column(DateTime(timezone=True), nullable=True, index=True)
    delivery_attempts = Column(Integer, nullable=True)


class PasswordResetChallenge(Base):
    __tablename__ = "password_reset_challenges"
    user_uuid = Column(Uuid(), nullable=False)
    __table_args__ = ({"schema": "auth"},)

    user_id = Column(
        Integer, ForeignKey("users.users.id", ondelete="CASCADE"), primary_key=True
    )
    email = Column(String, nullable=False)
    token_digest = Column(String(64), nullable=False, unique=True)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    delivery_payload = Column(String, nullable=True)
    delivery_due_at = Column(DateTime(timezone=True), nullable=True, index=True)
    delivery_attempts = Column(Integer, nullable=True)
