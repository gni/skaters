from fastapi import HTTPException, Request


def require_unique_query_params(*keys: str):
    def check(request: Request) -> None:
        if any(len(request.query_params.getlist(key)) > 1 for key in keys):
            raise HTTPException(status_code=400, detail="Duplicate query parameter")

    return check
