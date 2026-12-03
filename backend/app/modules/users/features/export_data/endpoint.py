from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from app.modules.auth.public import Principal, get_async_principal
from app.modules.users.contracts import PersonalDataExport
from app.modules.users.features.export_data import handler
from app.shared.db.async_dependencies import AsyncRequestSession

router = APIRouter()


@router.post("/me/export", response_model=PersonalDataExport)
async def export_current_account(
    request: Request,
    current_user: Annotated[Principal, Depends(get_async_principal)],
    session: AsyncRequestSession,
) -> Response:
    return await handler.export_account(request, current_user, session)
