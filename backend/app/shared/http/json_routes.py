from json import JSONDecodeError, loads
from math import isfinite
from re import ASCII, IGNORECASE, compile

from fastapi import HTTPException, Request
from fastapi.routing import APIRoute

_token = r"[!#$%&'*+.^_`|~0-9A-Za-z-]+"
_quoted = r'"(?:[\t\x20-\x21\x23-\x5b\x5d-\x7e\x80-\xff]|\\[\t\x20-\x7e\x80-\xff])*"'
_json_content_type = compile(
    rf"[ \t]*application/json(?:[ \t]*;[ \t]*{_token}=(?:{_token}|{_quoted}))*[ \t]*",
    ASCII | IGNORECASE,
)


def _reject_nonfinite_number(_: str) -> None:
    raise ValueError("Non-finite JSON number")


def _finite_float(value: str) -> float:
    number = float(value)
    if not isfinite(number):
        _reject_nonfinite_number(value)
    return number


class JSONBodyRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()
        if (
            self.body_field is None
            or getattr(self.body_field.field_info, "media_type", None)
            != "application/json"
        ):
            return handler

        async def require_json(request: Request):
            content_types = request.headers.getlist("content-type")
            if len(content_types) != 1 or not _json_content_type.fullmatch(
                content_types[0]
            ):
                raise HTTPException(
                    status_code=415, detail="Content-Type must be application/json"
                )
            encodings = request.headers.getlist("content-encoding")
            if encodings and (
                len(encodings) != 1 or encodings[0].strip().lower() != "identity"
            ):
                raise HTTPException(
                    status_code=415, detail="Unsupported Content-Encoding"
                )
            raw = await request.body()
            try:
                body = raw.decode("utf-8")
            except UnicodeDecodeError:
                raise HTTPException(
                    status_code=400, detail="JSON must be UTF-8"
                ) from None
            if "\x00" in body:
                raise HTTPException(status_code=400, detail="Invalid JSON body")
            depth = markers = 0
            in_string = escaped = False
            for char in body:
                if in_string:
                    if escaped:
                        escaped = False
                    elif char == "\\":
                        escaped = True
                    elif char == '"':
                        in_string = False
                elif char == '"':
                    in_string = True
                elif char in "[{,:":
                    markers += 1
                    if markers > 85_000:
                        raise HTTPException(
                            status_code=400, detail="JSON complexity limit exceeded"
                        )
                    if char in ",:":
                        continue
                    depth += 1
                    if depth > 32:
                        raise HTTPException(
                            status_code=400, detail="JSON nesting limit exceeded"
                        )
                elif char in "]}":
                    depth -= 1
            if raw:
                try:
                    loads(
                        body,
                        parse_constant=_reject_nonfinite_number,
                        parse_float=_finite_float,
                    )
                except JSONDecodeError:
                    pass
                except ValueError:
                    raise HTTPException(
                        status_code=400, detail="Invalid JSON number"
                    ) from None
            return await handler(request)

        return require_json
