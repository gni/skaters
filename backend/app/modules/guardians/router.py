from fastapi import APIRouter

from app.modules.guardians.features.claim_invitation.endpoint import (
    router as claim_invitation_router,
)
from app.modules.guardians.features.confirm_guardian.endpoint import (
    router as confirm_guardian_router,
)
from app.modules.guardians.features.create_invitation.endpoint import (
    router as create_invitation_router,
)
from app.modules.guardians.features.list_pairings.endpoint import (
    router as list_pairings_router,
)
from app.modules.guardians.features.remove_pairing.endpoint import (
    router as remove_pairing_router,
)
from app.modules.guardians.features.share_check_in.endpoint import (
    router as share_check_in_router,
)

router = APIRouter()
router.include_router(list_pairings_router, prefix="/guardians")
router.include_router(create_invitation_router, prefix="/guardians")
router.include_router(claim_invitation_router, prefix="/guardians")
router.include_router(confirm_guardian_router, prefix="/guardians")
router.include_router(remove_pairing_router, prefix="/guardians")
router.include_router(share_check_in_router, prefix="/guardians")
