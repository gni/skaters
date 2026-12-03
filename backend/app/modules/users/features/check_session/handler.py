from fastapi import Response

from app.modules.auth.public import Principal


def check_session(_user: Principal) -> Response:
    return Response(status_code=204)
