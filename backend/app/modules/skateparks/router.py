from fastapi import APIRouter

from app.modules.skateparks.features.check_in.endpoint import router as check_in_router
from app.modules.skateparks.features.list_clusters.endpoint import router as clusters_router
from app.modules.skateparks.features.manage_check_ins.endpoint import router as manage_check_ins_router
from app.modules.skateparks.features.conditions.endpoint import router as conditions_router
from app.modules.skateparks.features.report_issue.endpoint import router as corrections_router
from app.modules.skateparks.features.list_countries.endpoint import (
    router as list_countries_router,
)
from app.modules.skateparks.features.list_parks.endpoint import (
    router as list_parks_router,
)
from app.modules.skateparks.features.list_submissions.endpoint import (
    router as list_submissions_router,
)
from app.modules.skateparks.features.route_to_park.endpoint import (
    router as route_to_park_router,
)
from app.modules.skateparks.features.submit_park.endpoint import (
    router as submit_park_router,
)
from app.modules.skateparks.features.get_park.endpoint import router as get_park_router
from app.modules.skateparks.features.search_parks.endpoint import router as search_parks_router
from app.modules.skateparks.geo import distance_km

__all__ = ["distance_km", "router"]

router = APIRouter()
router.include_router(list_countries_router, prefix="/skateparks")
router.include_router(list_parks_router, prefix="/skateparks")
router.include_router(list_submissions_router, prefix="/skateparks")
router.include_router(submit_park_router, prefix="/skateparks")
router.include_router(check_in_router, prefix="/skateparks")
router.include_router(manage_check_ins_router, prefix="/skateparks")
router.include_router(conditions_router, prefix="/skateparks")
router.include_router(corrections_router, prefix="/skateparks")
router.include_router(route_to_park_router, prefix="/skateparks")
router.include_router(search_parks_router, prefix="/skateparks")
router.include_router(clusters_router, prefix='/skateparks')
# Keep single-segment dynamic routes after all fixed public routes.
router.include_router(get_park_router, prefix="/skateparks")
