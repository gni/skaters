"""Remove expired location records, sessions, and account challenges."""

import asyncio
import logging
import os
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from fastapi import FastAPI
from sqlalchemy.exc import SQLAlchemyError
from starlette.concurrency import run_in_threadpool

from app.config import external_maintenance_enabled
from app.modules.auth.public import purge_expired as purge_expired_auth
from app.modules.location.public import purge_expired as purge_expired_shares
from app.modules.meetups.public import purge_expired as purge_expired_meetups
from app.modules.skateparks.public import purge_expired_conditions
from app.modules.users.public import purge_expired_check_in_cooldowns
from app.shared.db.unit_of_work import Transaction

logger = logging.getLogger(__name__)
PURGE_INTERVAL_SECONDS = 300


def purge_expired_location_records() -> None:
    cutoff = datetime.now(UTC)
    with Transaction() as uow:
        purge_expired_meetups(uow.session, cutoff)
        purge_expired_shares(uow.session, cutoff)
        purge_expired_auth(uow.session, cutoff)
        purge_expired_conditions(uow.session, cutoff)
        uow.commit()
    # Keep profile locks separate from authentication and sharing retention locks.
    with Transaction() as uow:
        purge_expired_check_in_cooldowns(uow.session, cutoff)
        uow.commit()


async def run_location_cleanup(stop: asyncio.Event) -> None:
    while not stop.is_set():
        try:
            await run_in_threadpool(purge_expired_location_records)
        except SQLAlchemyError:
            logger.warning(
                "Could not purge expired records; will retry on the next pass"
            )
        try:
            await asyncio.wait_for(stop.wait(), timeout=PURGE_INTERVAL_SECONDS)
        except TimeoutError:
            continue


@asynccontextmanager
async def location_retention_lifespan(_app: FastAPI):
    if external_maintenance_enabled():
        yield
        return
    stop = asyncio.Event()
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(run_location_cleanup(stop))
        try:
            yield
        finally:
            stop.set()
