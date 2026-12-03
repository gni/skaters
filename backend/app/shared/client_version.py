"""Canonical release-version syntax shared by configuration and capabilities."""

import re

_VERSION = re.compile(r'(?:0|[1-9][0-9]{0,9})\.(?:0|[1-9][0-9]{0,9})\.(?:0|[1-9][0-9]{0,9})')


def parse_client_version(value: str) -> tuple[int, int, int]:
    if not isinstance(value, str) or len(value) > 32 or _VERSION.fullmatch(value) is None:
        raise ValueError('Client versions must use canonical major.minor.patch syntax')
    major, minor, patch = map(int, value.split('.'))
    if max(major, minor, patch) > 2147483647:
        raise ValueError('Client version component exceeds its allowed range')
    return major, minor, patch


def validate_client_version_policy(minimum: str | None, recommended: str | None) -> None:
    lower = parse_client_version(minimum) if minimum is not None else None
    preferred = parse_client_version(recommended) if recommended is not None else None
    if lower is not None and preferred is not None and preferred < lower:
        raise ValueError('Recommended client version must not be below the minimum')
