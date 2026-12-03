"""Delivery for a session-bound request to change the account email address."""

from datetime import timedelta
from hashlib import sha256

from app.modules.auth.models import EmailChangeChallenge
from app.modules.auth.reset_delivery import email_change_delivery_authorized, process_challenge_delivery

CHALLENGE_LIFETIME = timedelta(minutes=15)


def email_change_digest(code: str) -> str:
    return sha256(b'skaters:email-change:v1:' + code.encode('ascii')).hexdigest()


def email_change_delivery_is_current(recipient: str, code: str) -> bool:
    if not code.isascii() or len(code) != 43:
        return False
    return email_change_delivery_authorized(
        EmailChangeChallenge.__table__, digest=email_change_digest(code), recipient=recipient,
    )


def process_email_change_delivery(sender) -> bool:
    return process_challenge_delivery(
        sender, EmailChangeChallenge.__table__, email_change_digest,
        kind='email_change', email_change=True,
    )
