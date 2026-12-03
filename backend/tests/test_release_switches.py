"""Verify release switches against the actual ASGI application."""

import os
import secrets
import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

CHECK = r"""
import asyncio
import json
import os

from app.main import app


async def dispatch(path, method='GET', data=None, *, socket=False):
    sent = []
    body = json.dumps(data).encode() if data is not None else b''
    scope = {
        'type': 'websocket' if socket else 'http',
        'asgi': {'version': '3.0', 'spec_version': '2.4'},
        'http_version': '1.1', 'scheme': 'wss' if socket else 'https',
        'method': method, 'path': path, 'raw_path': path.encode(),
        'root_path': '', 'query_string': b'', 'subprotocols': [],
        'headers': [(b'host', b'security-tests.invalid'),
                    (b'origin', b'https://security-tests.invalid'),
                    (b'content-type', b'application/json')],
        'client': ('127.0.0.1', 12345), 'server': ('security-tests.invalid', 443),
    }
    # Use the same CSRF header as the browser client for mutating requests.
    if method == 'POST':
        scope['headers'].append((b'x-skater-action', b'1'))

    async def receive():
        if socket:
            return {'type': 'websocket.connect'}
        return {'type': 'http.request', 'body': body, 'more_body': False}

    async def send(message):
        sent.append(message)

    await app(scope, receive, send)
    if socket:
        return sent
    return sent[0]['status'], dict(sent[0]['headers']), b''.join(item.get('body', b'') for item in sent[1:])


async def main():
    enabled = os.environ['PUBLIC_REGISTRATION_ENABLED'] == 'true'
    private = os.environ['SKATERS_SERVICE_SURFACE'] == 'private'
    status, _, body = await dispatch('/capabilities')
    assert status == 200, status
    assert json.loads(body) == {
        'public_registration': enabled, 'youth_registration': False,
        'live_location': False, 'meetups': False,
        'guardian_pairing': False,
    }, body
    from app.config import settings
    settings.min_client_version = '1.9.0'
    settings.recommended_client_version = '1.10.0'
    status, _, body = await dispatch('/capabilities')
    assert status == 200, status
    capabilities = json.loads(body)
    if private:
        assert 'min_client_version' not in capabilities, body
        assert 'recommended_client_version' not in capabilities, body
    else:
        assert capabilities['min_client_version'] == '1.9.0', body
        assert capabilities['recommended_client_version'] == '1.10.0', body
    status, _, _ = await dispatch('/admin/skateparks/pending')
    assert status == (401 if private else 404), status
    if private:
        for path in ('/skateparks/', '/rides'):
            status, _, _ = await dispatch(path)
            assert status == 404, (path, status)
        status, _, _ = await dispatch('/auth/register', 'POST', {})
        assert status == 404, status
        # The private surface exposes its own MFA-required login at the same path.
        status, _, _ = await dispatch('/auth/login', 'POST', {
            'email': 'synthetic@example.invalid',
            'password': 'synthetic-release-switch-password-412',
        })
        assert status == 422, status
        return
    for method, path in (('GET', '/location/viewers'), ('POST', '/meetups/1/route'), ('POST', '/guardians/invite')):
        status, _, _ = await dispatch(path, method)
        assert status == 404, (method, path, status)
    unknown = await dispatch('/nonexistent-release-test-socket', socket=True)
    assert unknown and unknown[0]['type'] == 'websocket.close', unknown
    assert await dispatch('/location/ws', socket=True) == unknown
    for youth in ((True,) if enabled else (False, True)):
        status, headers, body = await dispatch('/auth/register', 'POST', {
            'email': 'closed-signup@example.com',
            'password': 'synthetic-release-switch-password-412', 'is_youth': youth,
            'accepted_terms_version': '1',
        })
        detail = 'Youth registration is closed' if enabled else 'Public registration is closed'
        assert status == 403 and json.loads(body) == {'detail': detail}, (status, body)
        assert b'set-cookie' not in headers


asyncio.run(main())
"""


class ReleaseSwitchTests(unittest.TestCase):
    def test_release_switches(self):
        backend = Path(__file__).resolve().parents[1]
        with TemporaryDirectory(prefix="skaters-release-switches-") as directory:
            root = Path(directory)
            shutil.copytree(
                backend / "app",
                root / "app",
                ignore=shutil.ignore_patterns(".env*", "__pycache__", "*.pyc"),
            )
            env = {
                "PATH": os.defpath,
                "PYTHONDONTWRITEBYTECODE": "1",
                "DATABASE_URL": "sqlite:///:memory:",
                "SECRET_KEY": secrets.token_hex(32),
                "COOKIE_SECURE": "true",
                "CORS_ORIGINS": '["https://security-tests.invalid"]',
                "YOUTH_REGISTRATION_ENABLED": "false",
                "LIVE_LOCATION_ENABLED": "false",
                "MEETUPS_ENABLED": "false",
                "GUARDIAN_PAIRING_ENABLED": "false",
            }
            for surface, flag in (("public", "false"), ("public", "true"), ("private", "true")):
                with self.subTest(surface=surface, admin_api_enabled=flag):
                    result = subprocess.run(
                        [sys.executable, "-c", CHECK],
                        check=False,
                        cwd=root,
                        env={
                            **env,
                            "SKATERS_SERVICE_SURFACE": surface,
                            "ADMIN_API_ENABLED": flag,
                            "PUBLIC_REGISTRATION_ENABLED": flag if surface == "public" else "false",
                            "COOKIE_SAMESITE": "strict" if surface == "private" else "lax",
                        },
                        capture_output=True,
                        text=True,
                        timeout=20,
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
