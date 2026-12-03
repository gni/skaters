from datetime import UTC, datetime


def as_utc(value: datetime) -> datetime:
    """Normalize a timestamp to UTC, treating naive values as already UTC."""
    return value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)
