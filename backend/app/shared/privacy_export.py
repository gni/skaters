"""Bounded serialization of explicitly selected personal-data fields.

Exports never silently truncate. The limit also fits the existing native HTTP
bridge without increasing its general response-size allowance.
"""

import json
from collections.abc import Callable
from datetime import UTC, datetime

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from sqlalchemy.ext.asyncio import AsyncSession

MAX_EXPORT_BYTES = 3 * 1024 * 1024
MAX_EXPORT_ROWS = 50_000


def export_too_large() -> HTTPException:
    return HTTPException(status_code=413, detail="personal_export_too_large", headers={"Cache-Control": "no-store"})


def _timestamp(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).isoformat()


def encode_export(value):
    return jsonable_encoder(value, custom_encoder={datetime: _timestamp})


def export_json(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


class ExportBudget:
    def __init__(self):
        self.bytes = 0
        self.rows = 0

    async def collect(self, session: AsyncSession, statement, *, transform: Callable[[dict], dict] | None = None) -> list[dict]:
        records = []
        result = await session.stream(statement.execution_options(yield_per=100))
        try:
            async for row in result.mappings():
                record = dict(row)
                if transform is not None:
                    record = transform(record)
                record = encode_export(record)
                self.rows += 1
                self.bytes += len(export_json(record)) + 1
                if self.rows > MAX_EXPORT_ROWS or self.bytes > MAX_EXPORT_BYTES:
                    raise export_too_large()
                records.append(record)
        finally:
            await result.close()
        return records
