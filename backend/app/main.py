from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from sqlalchemy.exc import SQLAlchemyError

from app import client_errors, csp_reports
from app.config import settings
from app.integrations.retention import location_retention_lifespan
from app.integrations.location_fanout import location_fanout_lifespan
from app.modules.admin import router as admin
from app.modules.auth import router as auth
from app.modules.friends import router as friends
from app.modules.guardians import router as guardians
from app.modules.location import router as location
from app.modules.meetups import router as meetups
from app.modules.rides import router as rides
from app.modules.rides.encryption import validate_configuration as validate_ride_encryption
from app.modules.skateparks import router as skateparks
from app.modules.users import router as users
from app.schema_readiness import database_schema_ready
from app.shared.db.async_session import async_engine
from app.shared.db.session import engine
from app.shared.http.client_ip import request_rate_limit_key
from app.shared.http.errors import install_error_handlers
from app.shared.http.middleware import install_middleware
from app.shared.security.rate_limit import shared_auth_limits_ready
from app.shared.logging import configure_log_redaction

limiter = Limiter(
    key_func=request_rate_limit_key,
    default_limits=[
        f"{settings.rate_limit_times} per {settings.rate_limit_seconds} seconds"
    ],
)
@asynccontextmanager
async def application_lifespan(application: FastAPI):
    validate_ride_encryption()
    try:
        async with location_fanout_lifespan():
            async with location_retention_lifespan(application):
                yield
    finally:
        await async_engine.dispose()


app = FastAPI(
    lifespan=application_lifespan,
    title=settings.project_name,
    redirect_slashes=False,
    docs_url="/docs" if settings.api_docs_enabled else None,
    redoc_url="/redoc" if settings.api_docs_enabled else None,
    openapi_url="/openapi.json" if settings.api_docs_enabled else None,
)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
install_error_handlers(app)
configure_log_redaction()
install_middleware(app)


class CapabilitiesResponse(BaseModel):
    public_registration: bool
    youth_registration: bool
    live_location: bool
    meetups: bool
    guardian_pairing: bool
    min_client_version: str | None = None
    recommended_client_version: str | None = None


@app.get("/capabilities", response_model=CapabilitiesResponse, response_model_exclude_none=True, tags=["capabilities"])
def capabilities():
    return {
        "public_registration": settings.public_registration_enabled,
        "youth_registration": settings.public_registration_enabled
        and settings.youth_registration_enabled,
        "live_location": settings.live_location_enabled,
        "meetups": settings.meetups_enabled,
        "guardian_pairing": settings.guardian_pairing_enabled,
        "min_client_version": settings.min_client_version if settings.skaters_service_surface == "public" else None,
        "recommended_client_version": settings.recommended_client_version if settings.skaters_service_surface == "public" else None,
    }


app.include_router(csp_reports.router)
app.include_router(client_errors.router)
app.include_router(auth.router, prefix="/auth", tags=["authentication"])
app.include_router(users.router, prefix="/users", tags=["users"])
if settings.skaters_service_surface == "private":
    app.include_router(admin.router, prefix="/admin", tags=["admin"])
else:
    app.include_router(skateparks.router, tags=["skateparks"])
    app.include_router(friends.router, tags=["friends"])
    app.include_router(rides.router, tags=["rides"])
    if settings.live_location_enabled:
        app.include_router(location.router, prefix="/location", tags=["location"])
    if settings.meetups_enabled:
        app.include_router(meetups.router, prefix="/meetups", tags=["meetups"])
    if settings.guardian_pairing_enabled:
        app.include_router(guardians.router, tags=["guardians"])


class HealthResponse(BaseModel):
    status: Literal["ok"]
    project: str


class ReadyResponse(BaseModel):
    status: Literal["ready"]


class NotReadyResponse(BaseModel):
    status: Literal["not_ready"]


@app.get("/health/live", include_in_schema=False, response_model=HealthResponse)
@app.get("/", tags=["health"], response_model=HealthResponse)
def read_root():
    return {"status": "ok", "project": settings.project_name}


@app.get(
    "/health/ready",
    include_in_schema=False,
    response_model=ReadyResponse,
    responses={503: {"model": NotReadyResponse}},
)
@app.get(
    "/readyz",
    include_in_schema=False,
    response_model=ReadyResponse,
    responses={503: {"model": NotReadyResponse}},
)
def readiness():
    try:
        with engine.connect() as connection:
            schema_ready = database_schema_ready(connection)
        if schema_ready and shared_auth_limits_ready():
            return {"status": "ready"}
    except SQLAlchemyError:
        pass
    return JSONResponse(
        status_code=503, content=NotReadyResponse(status="not_ready").model_dump()
    )
