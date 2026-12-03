from fastapi import APIRouter

from app.modules.friends.features.accept_request.endpoint import (
    router as accept_request_router,
)
from app.modules.friends.features.block_account.endpoint import (
    router as block_account_router,
)
from app.modules.friends.features.decline_request.endpoint import (
    router as decline_request_router,
)
from app.modules.friends.features.end_friendship.endpoint import (
    router as end_friendship_router,
)
from app.modules.friends.features.list_blocks.endpoint import (
    router as list_blocks_router,
)
from app.modules.friends.features.list_friends.endpoint import (
    router as list_friends_router,
)
from app.modules.friends.features.send_request.endpoint import (
    router as send_request_router,
)
from app.modules.friends.features.unblock_account.endpoint import (
    router as unblock_account_router,
)

from app.modules.friends.features.report_account.endpoint import router as report_account_router

router = APIRouter()
router.include_router(report_account_router, prefix='/friends')
router.include_router(list_friends_router, prefix="/friends")
router.include_router(send_request_router, prefix="/friends")
router.include_router(accept_request_router, prefix="/friends")
router.include_router(list_blocks_router, prefix="/friends")
router.include_router(block_account_router, prefix="/friends")
router.include_router(unblock_account_router, prefix="/friends")
router.include_router(decline_request_router, prefix="/friends")
router.include_router(end_friendship_router, prefix="/friends")
