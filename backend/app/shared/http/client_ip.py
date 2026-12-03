from ipaddress import IPv6Address, IPv6Network, ip_address

from starlette.requests import Request


def rate_limit_ip_key(host: str) -> str:
    try:
        address = ip_address(host)
    except ValueError:
        return "unknown"
    if isinstance(address, IPv6Address):
        if address.ipv4_mapped is not None:
            return str(address.ipv4_mapped)
        return str(IPv6Network((int(address), 64), strict=False))
    return str(address)


def request_rate_limit_key(request: Request) -> str:
    return rate_limit_ip_key(request.client.host) if request.client else "unknown"
