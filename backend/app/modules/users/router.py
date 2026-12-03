from fastapi import APIRouter

from app.config import settings

from app.modules.users.features.delete_account.endpoint import router as delete_account_router
from app.modules.users.features.export_data.endpoint import router as export_data_router
from app.modules.users.features.check_session.endpoint import (
    router as check_session_router,
)
from app.modules.users.features.favorite_parks.endpoint import (
    router as favorite_parks_router,
)
from app.modules.users.features.get_profile.endpoint import router as get_profile_router
from app.modules.users.features.logbook.endpoint import router as logbook_router
from app.modules.users.features.park_activity.endpoint import (
    router as park_activity_router,
)
from app.modules.users.features.update_profile.endpoint import (
    router as update_profile_router,
)

router = APIRouter()
router.include_router(get_profile_router)
router.include_router(check_session_router)
if settings.skaters_service_surface == "public":
    router.include_router(delete_account_router)
    router.include_router(export_data_router)
    router.include_router(update_profile_router)
    router.include_router(park_activity_router)
    router.include_router(logbook_router)
    router.include_router(favorite_parks_router)
