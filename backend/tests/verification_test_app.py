"""Loopback-only test app with a disposable verification outbox."""

import os
from pathlib import Path

from app.main import app
from app.modules.auth.router import get_password_reset_sender, get_verification_sender
from app.modules.auth.support import get_email_change_sender

scratch = Path.cwd()
if (
    not scratch.name.startswith("skaters-security-tests-")
    or os.environ.get("DATABASE_URL") != f"sqlite:///{scratch / 'security-tests.db'}"
):
    raise RuntimeError(
        "Verification test app requires the disposable security test runner"
    )


OUTBOX_PREFIX = {
    "email_flow_owner@example.com": "",
    "contain_reset@example.com": "containment-",
}


def capture_code(recipient: str, token: str) -> None:
    if recipient not in OUTBOX_PREFIX:
        raise RuntimeError("Unexpected verification test recipient")
    prefix = OUTBOX_PREFIX[recipient]
    with (scratch / f"{prefix}verification-outbox.txt").open(
        "x", encoding="ascii"
    ) as outbox:
        outbox.write(token)


def capture_reset_code(recipient: str, token: str) -> None:
    if recipient not in OUTBOX_PREFIX:
        raise RuntimeError("Unexpected password reset test recipient")
    prefix = OUTBOX_PREFIX[recipient]
    pending = scratch / f"{prefix}reset-outbox.pending"
    with pending.open("x", encoding="ascii") as outbox:
        outbox.write(token)
    pending.rename(scratch / f"{prefix}reset-outbox.txt")


def capture_email_change_code(recipient: str, token: str) -> None:
    if recipient not in {'email_change_new@example.com', 'email_change_taken@example.com'}:
        raise RuntimeError('Unexpected email change test recipient')
    pending = scratch / 'email-change-outbox.pending'
    with pending.open('x', encoding='ascii') as outbox:
        outbox.write(token)
    pending.replace(scratch / 'email-change-outbox.txt')


app.dependency_overrides[get_email_change_sender] = lambda: capture_email_change_code
app.dependency_overrides[get_verification_sender] = lambda: capture_code
app.dependency_overrides[get_password_reset_sender] = lambda: capture_reset_code
