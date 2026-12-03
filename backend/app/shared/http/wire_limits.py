from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send


def _invalid_framing(headers: list[tuple[bytes, bytes]]) -> bool:
    lengths = []
    encodings = 0
    for name, value in headers:
        name = name.lower()
        if name == b"content-length":
            lengths.append(value)
        elif name == b"transfer-encoding":
            encodings += 1
        elif name == b"trailer":
            return True
    return (
        len(lengths) > 1
        or encodings > 1
        or bool(lengths and (encodings or not lengths[0].strip(b" \t").isdigit()))
    )


def _normalized_host(headers: list[tuple[bytes, bytes]]) -> bytes | None:
    hosts = [value for name, value in headers if name.lower() == b"host"]
    if len(hosts) != 1:
        return None
    value = hosts[0]
    if not value or len(value) > 259 or any(character < 33 or character > 126 for character in value):
        return None
    if any(character in value for character in (b"/", b"\\", b"@", b",", b"%")):
        return None
    if value.count(b":") > 1 or value.startswith(b"["):
        return None
    hostname, separator, port = value.rpartition(b":")
    if separator:
        if not port or len(port) > 5 or not port.isascii() or not port.isdigit():
            return None
        if not 1 <= int(port) <= 65535:
            return None
    else:
        hostname = value
    if not hostname or len(hostname) > 253 or hostname.endswith(b"."):
        return None
    for label in hostname.lower().split(b"."):
        if not 1 <= len(label) <= 63 or label[0] == 45 or label[-1] == 45:
            return None
        if any(not (97 <= character <= 122 or 48 <= character <= 57 or character == 45) for character in label):
            return None
    return value.lower()


class LimitWireEnvelope:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return
        if scope["type"] == "http" and scope.get("method", "").upper() in {"TRACE", "TRACK", "CONNECT"}:
            await JSONResponse(
                {"detail": "Method not allowed"},
                status_code=405,
                headers={"Cache-Control": "no-store"},
            )(scope, receive, send)
            return
        headers = scope.get("headers", [])
        raw_path = (scope.get("raw_path") or b"").lower()
        path = scope["path"]
        status, detail = 0, ""
        if len(headers) > 50 or sum(len(k) + len(v) + 4 for k, v in headers) > 8192:
            status, detail = 431, "Request headers too large"
        elif _invalid_framing(headers):
            status, detail = 400, "Invalid request framing"
        else:
            normalized_host = _normalized_host(headers)
            if normalized_host is None:
                status, detail = 400, "Invalid Host header"
            elif (
                any(part in raw_path for part in (b"%2f", b"%5c", b"%3b", b";", b"\\"))
                or any(part in (b".", b"..") for part in raw_path.replace(b"%2e", b".").split(b"/"))
                or ";" in path
                or "\\" in path
                or any(part in (".", "..") for part in path.split("/"))
            ):
                status, detail = 400, "Invalid request path"
            else:
                scope = dict(scope)
                scope["headers"] = [
                    (name, normalized_host if name.lower() == b"host" else value)
                    for name, value in headers
                ]
        if not status:
            await self.app(scope, receive, send)
        elif scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
        else:
            await JSONResponse(
                {"detail": detail},
                status_code=status,
                headers={"Cache-Control": "no-store"},
            )(scope, receive, send)
