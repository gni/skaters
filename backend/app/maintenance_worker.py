"""Run the Skaters maintenance loop outside the API process."""

import asyncio
import logging
import signal

from app.integrations.retention import run_location_cleanup
from app.shared.logging import configure_log_redaction


async def main() -> None:
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    signals = (signal.SIGINT, signal.SIGTERM)
    for signum in signals:
        loop.add_signal_handler(signum, stop.set)
    try:
        logging.getLogger(__name__).info("Maintenance worker started")
        await run_location_cleanup(stop)
    finally:
        for signum in signals:
            loop.remove_signal_handler(signum)


if __name__ == "__main__":
    configure_log_redaction(level=logging.INFO)
    asyncio.run(main())
