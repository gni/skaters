"""Public security audit operations."""

from app.modules.admin.audit import (
    record_security_event,
    record_security_event_async,
)

__all__ = ['record_security_event', 'record_security_event_async']
