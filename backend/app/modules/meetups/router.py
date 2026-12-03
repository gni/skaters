from fastapi import APIRouter

from app.modules.meetups.features.get_revision.endpoint import (
    router as get_revision_router,
)
from app.modules.meetups.features.list_active.endpoint import router as list_active_router
from app.modules.meetups.features.list_spots.endpoint import router as list_spots_router
from app.modules.meetups.features.remove_spot.endpoint import (
    router as remove_spot_router,
)
from app.modules.meetups.features.route_to_spot.endpoint import (
    router as route_to_spot_router,
)
from app.modules.meetups.features.set_spot.endpoint import router as set_spot_router

__all__ = ["router"]

router = APIRouter()
router.include_router(list_active_router)
router.include_router(list_spots_router)
router.include_router(get_revision_router)
router.include_router(set_spot_router)
router.include_router(remove_spot_router)
router.include_router(route_to_spot_router)
