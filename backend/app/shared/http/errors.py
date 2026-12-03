import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DBAPIError
from sqlalchemy.exc import TimeoutError as DatabasePoolTimeout


async def database_pool_unavailable(_request, _exc):
    return JSONResponse(
        status_code=503, content={"detail": "Database temporarily unavailable"}
    )


async def database_operation_unavailable(request, exc):
    sqlstate = getattr(exc.orig, "sqlstate", None)
    if sqlstate in {"23505", "23503", "23514"}:
        return JSONResponse(
            status_code=409,
            content={"detail": "Database constraint conflict"},
            headers={"Cache-Control": "no-store"},
        )
    if sqlstate in {"57014", "55P03", "40P01", "40001"}:
        return await database_pool_unavailable(request, exc)

    if (
        not isinstance(sqlstate, str)
        or len(sqlstate) != 5
        or any(char not in "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ" for char in sqlstate)
    ):
        sqlstate = "unknown"
    logging.getLogger(__name__).error(
        "Unhandled database operation failure (SQLSTATE %s)", sqlstate
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error"},
        headers={"Cache-Control": "no-store"},
    )


async def validation_error(_request: Request, _exc: RequestValidationError):
    return JSONResponse(
        status_code=422,
        content={
            "detail": [
                {
                    "loc": [],
                    "msg": "Invalid request. Check the submitted fields and try again.",
                    "type": "invalid_request",
                },
            ]
        },
    )


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(DatabasePoolTimeout, database_pool_unavailable)
    app.add_exception_handler(DBAPIError, database_operation_unavailable)
    app.add_exception_handler(RequestValidationError, validation_error)
