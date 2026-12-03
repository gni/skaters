from fastapi import APIRouter

from app.modules.location.features.get_revision.endpoint import (
    router as get_revision_router,
)
from app.modules.location.features.list_viewers.endpoint import (
    router as list_viewers_router,
)
from app.modules.location.features.live_socket.endpoint import (
    router as live_socket_router,
)
from app.modules.location.features.revoke_share.endpoint import (
    router as revoke_share_router,
)
from app.modules.location.features.share_location.endpoint import (
    router as share_location_router,
)
from app.modules.location.support import SESSION_CHECK_SECONDS

__all__ = ["SESSION_CHECK_SECONDS", "router"]

router = APIRouter()
router.include_router(get_revision_router)
router.include_router(share_location_router)
router.include_router(list_viewers_router)
router.include_router(revoke_share_router)
router.include_router(live_socket_router)
