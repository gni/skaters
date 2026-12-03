"""Request-scoped database transaction dependencies."""

from collections.abc import Iterator
from typing import Annotated

from fastapi import Depends
from sqlalchemy.orm import Session

from app.shared.db.unit_of_work import Transaction


def get_uow() -> Iterator[Transaction]:
    with Transaction() as uow:
        yield uow


def get_session(uow: Annotated[Transaction, Depends(get_uow)]) -> Session:
    return uow.session


RequestSession = Annotated[Session, Depends(get_session)]
