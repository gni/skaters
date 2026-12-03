"""Optional TLS SMTP delivery for signed-in email verification."""

import smtplib
import ssl
from email.message import EmailMessage

from app.config import Settings
from app.shared.mail.port import CodeMailer


class VerificationDeliveryError(Exception):
    """The verification message could not be submitted for delivery."""


def build_verification_sender(
    config: Settings,
    *,
    password_reset: bool = False,
    email_change: bool = False,
) -> CodeMailer | None:
    host = (config.verification_smtp_host or "").strip()
    sender = config.verification_smtp_from
    username = config.verification_smtp_username
    password = config.verification_smtp_password
    if not host or not sender or not username or not password:
        return None

    def send(recipient: str, token: str) -> None:
        try:
            message = EmailMessage()
            message["From"] = sender
            message["To"] = recipient
            if email_change:
                message["Subject"] = "Confirm your Skaters email change"
                instructions = "Enter this code in the email change dialog of the Skaters session that requested it. Confirm only if you intend to change your account email to this address:"
            elif password_reset:
                message["Subject"] = "Reset your Skaters password"
                instructions = "Enter this code on the Skaters password reset screen:"
            else:
                message["Subject"] = "Verify your Skaters email address"
                instructions = "Enter this code in your Skaters profile to verify your email address:"
            message.set_content(
                f"{instructions}\n\n"
                f"{token}\n\n"
                "This code expires 15 minutes after it was requested. "
                "If you did not request it, you can ignore this email.\n"
            )
            with smtplib.SMTP_SSL(
                host,
                config.verification_smtp_port,
                timeout=5,
                context=ssl.create_default_context(),
            ) as smtp:
                smtp.login(username, password.get_secret_value())
                smtp.send_message(message, from_addr=sender, to_addrs=[recipient])
        except (OSError, smtplib.SMTPException, ValueError):
            detail = (
                "Password reset email is unavailable"
                if password_reset
                else "Verification email is unavailable"
            )
            raise VerificationDeliveryError(detail) from None

    return send
