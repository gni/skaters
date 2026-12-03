from typing import Annotated

from fastapi import Depends, HTTPException, Request

import app.modules.auth.public as security
from app.shared.db.async_dependencies import AsyncRequestSession
from app.modules.auth.public import Principal, get_async_admin_principal


async def _require_admin_access(
    request: Request,
    user: Annotated[Principal, Depends(get_async_admin_principal)],
    session: AsyncRequestSession,
) -> None:
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        await security.require_recent_admin_auth_async(request, user, session)


def _require_unique_admin_query_keys(request: Request) -> None:
    seen: set[str] = set()
    for key, _ in request.query_params.multi_items():
        if key in seen:
            raise HTTPException(status_code=400, detail="Duplicate query parameter")
        seen.add(key)
