"""Strict mutual TLS for private service connections, isolated from external TLS."""

import ssl
from pathlib import Path

GROUP = "X25519MLKEM768"
SIGNATURE = "mldsa65"
CIPHERSUITES = "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256"


def internal_context(directory: Path, *, server: bool) -> ssl.SSLContext:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER if server else ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    context.maximum_version = ssl.TLSVersion.TLSv1_3
    context.verify_mode = ssl.CERT_REQUIRED
    context.options |= ssl.OP_NO_TICKET
    if server:
        context.num_tickets = 0
    else:
        context.check_hostname = True
        context.hostname_checks_common_name = False
    try:
        context.set_groups(GROUP)
        context.set_server_sigalgs(SIGNATURE)
        context.set_client_sigalgs(SIGNATURE)
        context.set_ciphersuites(CIPHERSUITES)
    except (AttributeError, NotImplementedError, ssl.SSLError, ValueError):
        raise RuntimeError("Private TLS requires Python 3.15 and an OpenSSL build supporting ML-KEM and ML-DSA") from None
    context.load_verify_locations(cafile=str(directory / "ca.crt"))
    context.load_cert_chain(str(directory / "tls.crt"), str(directory / "tls.key"))
    return context
