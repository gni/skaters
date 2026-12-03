from fastapi import APIRouter, Depends

from app.modules.admin.dependencies import (
    _require_admin_access,
    _require_unique_admin_query_keys,
)
from app.modules.admin.features.list_pending_parks.endpoint import (
    router as list_pending_parks_router,
)
from app.modules.admin.features.reject_park.endpoint import router as reject_park_router
from app.modules.admin.features.review_corrections.endpoint import router as review_corrections_router
from app.modules.admin.features.update_park_status.endpoint import (
    router as update_park_status_router,
)

router = APIRouter(
    dependencies=[
        Depends(_require_admin_access),
        Depends(_require_unique_admin_query_keys),
    ]
)
router.include_router(list_pending_parks_router)
router.include_router(update_park_status_router)
router.include_router(reject_park_router)
router.include_router(review_corrections_router)

from app.modules.admin.features.review_abuse.endpoint import router as review_abuse_router

router.include_router(review_abuse_router)

from app.modules.admin.features.list_audit_events.endpoint import router as list_audit_events_router

router.include_router(list_audit_events_router)
