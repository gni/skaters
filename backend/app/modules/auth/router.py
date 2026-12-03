from fastapi import APIRouter

from app.config import settings
from app.modules.auth.features.login.endpoint import private_router as private_login_router

from app.modules.auth.features.change_email.endpoint import router as change_email_router
from app.modules.auth.features.change_password.endpoint import (
    router as change_password_router,
)
from app.modules.auth.features.email_verification.endpoint import (
    request_email_verification,
)
from app.modules.auth.features.email_verification.endpoint import (
    router as email_verification_router,
)
from app.modules.auth.features.login.endpoint import login_for_access_token
from app.modules.auth.features.login.endpoint import router as login_router
from app.modules.auth.features.logout.endpoint import router as logout_router
from app.modules.auth.features.password_reset.endpoint import (
    router as password_reset_router,
)
from app.modules.auth.features.reauthenticate.endpoint import router as reauthenticate_router
from app.modules.auth.features.refresh.endpoint import router as refresh_router
from app.modules.auth.features.register.endpoint import router as register_router
from app.modules.auth.support import get_password_reset_sender, get_verification_sender
from app.shared.mail.smtp import VerificationDeliveryError

__all__ = [
    "VerificationDeliveryError",
    "get_password_reset_sender",
    "get_verification_sender",
    "login_for_access_token",
    "request_email_verification",
    "router",
]

router = APIRouter()
if settings.skaters_service_surface == "private":
    router.include_router(private_login_router)
else:
    router.include_router(register_router)
    router.include_router(login_router)
router.include_router(refresh_router)
router.include_router(reauthenticate_router)
if settings.skaters_service_surface == "public":
    router.include_router(email_verification_router)
    router.include_router(password_reset_router)
    router.include_router(change_password_router)
    router.include_router(change_email_router)
router.include_router(logout_router)
