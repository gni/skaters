import logging
from collections.abc import Callable
from hmac import digest
from secrets import token_hex
from typing import Annotated

from fastapi import (
    Depends,
    HTTPException,
)

from app.config import email_delivery_mode, email_queue_enabled, settings
from app.shared.mail.port import CodeMailer
from app.modules.auth import sessions as security
from app.shared.mail.smtp import (
    VerificationDeliveryError,
    build_verification_sender,
)
from app.shared.security.rate_limit import auth_attempt_budget



CookieToken = Annotated[str | None, Depends(security.get_token_from_cookie)]


_DUMMY_PASSWORD_HASH = security.get_password_hash(token_hex(32))


_LOGIN_KEY = digest(
    settings.secret_key.encode(), b"skaters:auth:login-identifier:v1", "sha256"
)


_LOGIN_ATTEMPTS = auth_attempt_budget("login_attempts", attempts=8, seconds=300)


_LOGIN_IP_ATTEMPTS = auth_attempt_budget("login_ip_attempts", attempts=30, seconds=300)


_REGISTRATION_ATTEMPTS = auth_attempt_budget(
    "registration_attempts", attempts=5, seconds=600
)


_PASSWORD_CHANGE_ATTEMPTS = auth_attempt_budget(
    "password_change_attempts", attempts=5, seconds=300
)


_EMAIL_CONFIRM_ATTEMPTS = auth_attempt_budget(
    "email_confirm_attempts", attempts=10, seconds=300
)


_EMAIL_REQUEST_ATTEMPTS = auth_attempt_budget(
    "email_request_attempts", attempts=3, seconds=900
)

_EMAIL_CHANGE_REQUEST_ATTEMPTS = auth_attempt_budget('email_change_request', attempts=3, seconds=900)
_EMAIL_CHANGE_RECIPIENT_ATTEMPTS = auth_attempt_budget('email_change_recipient', attempts=3, seconds=900)
_EMAIL_CHANGE_IP_ATTEMPTS = auth_attempt_budget('email_change_ip', attempts=20, seconds=900)
_EMAIL_CHANGE_CONFIRM_ATTEMPTS = auth_attempt_budget('email_change_confirm', attempts=10, seconds=300)


_RESET_REQUEST_IP_ATTEMPTS = auth_attempt_budget(
    "reset_request_ip_attempts", attempts=20, seconds=900
)


_RESET_REQUEST_EMAIL_ATTEMPTS = auth_attempt_budget(
    "reset_request_email_attempts", attempts=3, seconds=900
)


_RESET_CONFIRM_IP_ATTEMPTS = auth_attempt_budget(
    "reset_confirm_ip_attempts", attempts=10, seconds=300
)


def get_verification_sender() -> CodeMailer | None:
    """Return the configured (recipient, token) sender, or disable issuance."""
    return build_verification_sender(settings)


VerificationSender = Annotated[
    CodeMailer | None, Depends(get_verification_sender)
]


def get_email_change_sender() -> CodeMailer | None:
    return build_verification_sender(settings, email_change=True)


EmailChangeSender = Annotated[CodeMailer | None, Depends(get_email_change_sender)]


_COMMON_PASSWORDS = frozenset(
    {
        "12345678",
        "123456789",
        "1234567890",
        "11111111",
        "00000000",
        "87654321",
        "qwertyuiop",
        "qwerty123",
        "qwerty1234",
        "asdfghjkl",
        "password",
        "password1",
        "password123",
        "password123!",
        "passw0rd",
        "admin123",
        "administrator",
        "welcome1",
        "welcome123",
        "letmein123",
        "iloveyou",
        "iloveyou1",
        "monkey123",
        "dragon123",
        "abc12345",
        "skaters123",
        "skateboard",
    }
)


def _reject_common_password(password: str) -> None:
    if password.strip().casefold() in _COMMON_PASSWORDS:
        raise HTTPException(
            status_code=400,
            detail="That password is too common. Choose a different one.",
        )


_REFRESH_IP_ATTEMPTS = auth_attempt_budget(
    "refresh_ip_attempts", attempts=120, seconds=60
)


def _email_delivery_mode() -> bool | None:
    return email_delivery_mode()


def _durable_email_delivery(unavailable_message: str) -> bool:
    mode = _email_delivery_mode()
    if mode is None:
        raise HTTPException(status_code=503, detail=unavailable_message)
    return mode


def _send_or_queue(
    sender: CodeMailer, recipient: str, code: str, *, kind: str
) -> None:
    if not email_queue_enabled():
        sender(recipient, code)
        return
    from app.shared.mail.queue import enqueue_email

    enqueue_email(kind, recipient, code)


def _deliver_password_reset(
    sender: CodeMailer, recipient: str, code: str
) -> None:
    from sqlalchemy.exc import SQLAlchemyError

    from app.modules.auth.reset_delivery import reset_delivery_is_current

    try:
        if reset_delivery_is_current(recipient, code):
            _send_or_queue(sender, recipient, code, kind="password_reset")
    except SQLAlchemyError:
        logging.getLogger(__name__).warning("Password reset delivery state unavailable")
    except VerificationDeliveryError:
        pass


def get_password_reset_sender() -> CodeMailer | None:
    return build_verification_sender(settings, password_reset=True)


PasswordResetSender = Annotated[
    CodeMailer | None, Depends(get_password_reset_sender)
]


_RESET_RESPONSE_MIN_SECONDS = 0.025



