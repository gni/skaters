"""Private API listener and authenticated readiness probe."""

import argparse
import os
import ssl
from collections.abc import Callable
from http.client import HTTPSConnection
from pathlib import Path

from app.shared.security.internal_tls import internal_context

SERVER_CERTS = Path("/run/skaters-internal/server")
PROBE_CERTS = Path("/run/skaters-internal/probe")


def probe(host: str) -> None:
    context = internal_context(PROBE_CERTS, server=False)
    connection = HTTPSConnection(host, 8000, context=context, timeout=3)
    try:
        connection.connect()
        socket = connection.sock
        if socket is None or (socket.group() or "").casefold() != "x25519mlkem768":
            raise SystemExit("Private API did not negotiate the required hybrid group")
        for signature in (socket.client_sigalg(), socket.server_sigalg()):
            if (signature or "").casefold().replace("-", "") != "mldsa65":
                raise SystemExit("Private API did not negotiate ML-DSA-65 mutual authentication")
        connection.request("GET", "/readyz", headers={"Host": "127.0.0.1"})
        response = connection.getresponse()
        if response.status != 200:
            raise SystemExit("Private API is not ready")
    finally:
        connection.close()


def serve() -> None:
    import uvicorn

    from app.config import settings
    from app.schema_readiness import main as schema_ready

    context = internal_context(SERVER_CERTS, server=True)
    private = settings.skaters_service_surface == "private"
    schema_ready()

    def context_factory(_config: uvicorn.Config, _default: Callable[[], ssl.SSLContext]) -> ssl.SSLContext:
        return context

    max_requests = os.environ.get("UVICORN_LIMIT_MAX_REQUESTS", "")
    forwarded = os.environ.get("FORWARDED_ALLOW_IPS", "")
    development = os.environ.get("SKATERS_PQ_DEV") == "1"
    if development and private:
        raise SystemExit("PQ development mode cannot serve the private console")
    expected_proxy = "172.30.241.10" if development else ("172.30.240.10" if private else "172.30.239.10")
    if forwarded != expected_proxy:
        raise SystemExit("Private API requires the configured ingress proxy address")
    uvicorn.run(
        "app.main:app",
        host="172.30.240.11" if private else "0.0.0.0",
        port=8000,
        workers=1,
        access_log=False,
        proxy_headers=True,
        forwarded_allow_ips=forwarded,
        limit_concurrency=64 if private else int(os.environ.get("UVICORN_LIMIT_CONCURRENCY", "512")),
        limit_max_requests=None if private or not max_requests else int(max_requests),
        ws="none" if private else "websockets",
        ws_max_size=1024,
        ws_max_queue=4,
        ws_per_message_deflate=False,
        ssl_keyfile=str(SERVER_CERTS / "tls.key"),
        ssl_certfile=str(SERVER_CERTS / "tls.crt"),
        ssl_context_factory=context_factory,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("serve")
    check = commands.add_parser("probe")
    check.add_argument("host", choices=("backend", "console-backend"))
    args = parser.parse_args()
    if args.command == "serve":
        serve()
    else:
        probe(args.host)


if __name__ == "__main__":
    main()
