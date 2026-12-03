from fastapi import HTTPException, Request, Response

import app.modules.auth.public as security
from app.modules.users.contracts import User


def read_current_user(
    request: Request,
    response: Response,
    current_user: User,
):
    token = security.get_token_from_cookie(request)
    identity = security.read_token(token, purpose="session") if token else None
    if identity is None:
        raise HTTPException(status_code=401, detail="Could not validate credentials")
    response.headers[security.SESSION_BINDING_HEADER] = security.session_binding(
        identity.session_id
    )
    response.headers["Cache-Control"] = "no-store"
    return current_user
