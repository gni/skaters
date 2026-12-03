from types import TracebackType
from typing import Self

from app.shared.db.session import SessionLocal


class Transaction:
    def __enter__(self) -> Self:
        self.session = SessionLocal()
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        self.session.close()

    def commit(self) -> None:
        self.session.commit()
