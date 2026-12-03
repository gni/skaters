"""Delivery contract for verification and password-reset messages."""

from typing import Protocol


class CodeMailer(Protocol):
    def __call__(self, recipient: str, token: str, /) -> None:
        """Submit a short-lived account verification or recovery code."""
