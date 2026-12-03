from fastapi import APIRouter

from app.modules.rides.features.get_ride.endpoint import router as get_ride_router
from app.modules.rides.features.list_rides.endpoint import router as list_rides_router
from app.modules.rides.features.save_ride.endpoint import router as save_ride_router
from app.modules.rides.features.update_ride.endpoint import router as update_ride_router
from app.modules.rides.features.delete_ride.endpoint import router as delete_ride_router

router = APIRouter()
router.include_router(save_ride_router, prefix="/rides")
router.include_router(list_rides_router, prefix="/rides")
router.include_router(get_ride_router, prefix="/rides")
router.include_router(update_ride_router, prefix="/rides")
router.include_router(delete_ride_router, prefix="/rides")
