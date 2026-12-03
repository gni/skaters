"""Verify structured logs without exposing credentials or private URLs."""

import asyncio
import json
import logging
import unittest

from app.shared.logging import RedactingFormatter, request_id_context


class StructuredLoggingTests(unittest.IsolatedAsyncioTestCase):
    async def test_structured_logging_redacts_and_correlates(self):
        formatter = RedactingFormatter(logging.Formatter())

        async def emit(identifier):
            token = request_id_context.set(identifier)
            try:
                await asyncio.sleep(0)
                record = logging.LogRecord(
                    "test", logging.WARNING, __file__, 1,
                    "Authorization: Bearer synthetic-token\nCookie: session=synthetic-secret",
                    (), None,
                )
                line = formatter.format(record)
                self.assertNotIn("\n", line)
                data = json.loads(line)
                self.assertEqual(data["request_id"], identifier)
                self.assertEqual(data["level"], "WARNING")
                self.assertNotIn("synthetic-token", line)
                self.assertNotIn("synthetic-secret", line)
                return data
            finally:
                request_id_context.reset(token)

        first, second = await asyncio.gather(emit("request-a"), emit("request-b"))
        self.assertNotEqual(first["request_id"], second["request_id"])
        self.assertIsNone(request_id_context.get())

        args = ("192.0.2.1:1234", "GET", "/parks?lat=12.345678&lon=23.456789", "1.1", 200)
        record = logging.LogRecord(
            "uvicorn.access", logging.INFO, __file__, 1,
            '%s - "%s %s HTTP/%s" %d', args, None,
        )
        line = formatter.format(record)
        self.assertNotIn("12.345678", line)
        self.assertNotIn("23.456789", line)
        self.assertNotIn("192.0.2.1", line)
        self.assertEqual(record.args, args)
        self.assertIn("200", json.loads(line)["message"])
