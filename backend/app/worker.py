"""Unified worker entrypoint for scheduled maintenance and durable email jobs."""

import asyncio
import logging
import signal
from threading import Event

from app.config import email_queue_enabled, external_maintenance_enabled
from app.integrations.retention import run_location_cleanup
from app.shared.logging import configure_log_redaction

logger = logging.getLogger(__name__)


async def main() -> None:
    maintenance_enabled = external_maintenance_enabled()
    email_enabled = email_queue_enabled()
    if not (maintenance_enabled or email_enabled):
        raise SystemExit("Enable external maintenance or durable email delivery before starting the worker")

    stop = asyncio.Event()
    email_stop = Event()
    loop = asyncio.get_running_loop()
    signals = (signal.SIGINT, signal.SIGTERM)

    def shutdown() -> None:
        email_stop.set()
        stop.set()

    async def maintenance() -> None:
        try:
            await run_location_cleanup(stop)
        finally:
            shutdown()

    async def email() -> None:
        from app.email_worker import main as run_email_worker

        try:
            await asyncio.to_thread(run_email_worker, email_stop)
        finally:
            shutdown()

    for signum in signals:
        loop.add_signal_handler(signum, shutdown)
    try:
        logger.info("Worker started: maintenance=%s email=%s", maintenance_enabled, email_enabled)
        async with asyncio.TaskGroup() as tasks:
            if maintenance_enabled:
                tasks.create_task(maintenance())
            if email_enabled:
                tasks.create_task(email())
    finally:
        shutdown()
        for signum in signals:
            loop.remove_signal_handler(signum)


if __name__ == "__main__":
    configure_log_redaction(level=logging.INFO)
    asyncio.run(main())
