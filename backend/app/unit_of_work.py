"""Transitional export for shared transaction management."""

from app.shared.db.unit_of_work import Transaction as UnitOfWork

__all__ = ["UnitOfWork"]
