"""Security regressions. Run through backend/run_security_tests.py."""

import json
import socket
import subprocess
import sys
import unittest
from datetime import UTC
from http.client import HTTPConnection
from time import monotonic, sleep
from unittest.mock import patch

from app.shared.security.attempt_budget import AttemptBudget
from fastapi import HTTPException
from websockets.sync.client import connect


class AttemptBudgetTests(unittest.TestCase):
    def test_rejection_does_not_extend_window(self):
        budget = AttemptBudget(attempts=2, seconds=10)
        with patch("app.shared.security.attempt_budget.monotonic", return_value=100) as clock:
            budget.check("first")
            budget.check("first")
            clock.return_value = 109
            with self.assertRaises(HTTPException) as raised:
                budget.check("first")
            self.assertEqual(raised.exception.status_code, 429)
            self.assertEqual(raised.exception.headers["Retry-After"], "1")
            budget.check("other")
            clock.return_value = 110
            budget.check("first")


class LocationRetentionScheduleTests(unittest.IsolatedAsyncioTestCase):
    async def test_cleanup_retries_after_database_error_and_stops_on_shutdown(self):
        import asyncio

        from app.integrations.retention import (
            location_retention_lifespan,
            purge_expired_location_records,
        )
        from app.main import app
        from sqlalchemy.exc import SQLAlchemyError

        repeated = asyncio.Event()
        calls = 0

        async def run_cleanup(function):
            nonlocal calls
            self.assertIs(function, purge_expired_location_records)
            calls += 1
            if calls == 1:
                raise SQLAlchemyError("Synthetic cleanup failure")
            if calls == 3:
                repeated.set()

        with (
            patch("app.integrations.retention.PURGE_INTERVAL_SECONDS", 0.01),
            patch("app.integrations.retention.run_in_threadpool", side_effect=run_cleanup),
            self.assertLogs("app.integrations.retention", level="WARNING") as logs,
        ):

            async def exercise_lifespan():
                async with location_retention_lifespan(app):
                    await repeated.wait()

            await asyncio.wait_for(exercise_lifespan(), timeout=3)
            calls_at_shutdown = calls
            await asyncio.sleep(0.05)
            self.assertEqual(calls, calls_at_shutdown)

        self.assertGreaterEqual(calls_at_shutdown, 3)
        self.assertTrue(
            any("will retry on the next pass" in line for line in logs.output)
        )


class DisposableAPI:
    server_args = ("app.main:app",)
    server_env = None
    origin = "https://security-tests.invalid"

    @classmethod
    def setUpClass(cls):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            cls.port = listener.getsockname()[1]
            fd = listener.fileno()
            cls.server = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    *cls.server_args,
                    "--fd",
                    str(fd),
                    "--no-access-log",
                    "--no-proxy-headers",
                ],
                pass_fds=(fd,),
                env=cls.server_env,
            )
        cls.addClassCleanup(cls.stop_server)
        deadline = monotonic() + 10
        while monotonic() < deadline and cls.server.poll() is None:
            try:
                if cls.request("GET", "/readyz")[0] == 200:
                    return
            except OSError:
                pass
            sleep(0.05)
        raise RuntimeError("Disposable API did not become ready")

    @classmethod
    def stop_server(cls):
        if cls.server.poll() is None:
            cls.server.terminate()
            try:
                cls.server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.server.kill()
                cls.server.wait(timeout=5)

    @classmethod
    def request(
        cls,
        method,
        path,
        *,
        data=None,
        cookie=None,
        source_ip="127.0.0.1",
        share_revision=None,
    ):
        headers = {"Origin": cls.origin, "X-Skater-Action": "1"}
        if share_revision is not None:
            headers["X-Skater-Share-Revision"] = share_revision
        if data is not None:
            headers["Content-Type"] = "application/json"
        if cookie is not None:
            headers["Cookie"] = cookie
        conn = HTTPConnection(
            "127.0.0.1", cls.port, timeout=4, source_address=(source_ip, 0)
        )
        try:
            conn.request(
                method, path, json.dumps(data) if data is not None else None, headers
            )
            response = conn.getresponse()
            body = response.read()
            try:
                payload = json.loads(body) if body else None
            except (ValueError, UnicodeError) as exc:
                raise AssertionError(
                    f"{method} {path} returned HTTP {response.status} with a non-JSON body"
                ) from exc
            return response.status, payload, response.headers
        finally:
            conn.close()

    def create_share(self, method, path, *, cookie, data=None):
        status, payload, _ = self.request("GET", path + "/revision", cookie=cookie)
        self.assertEqual(status, 200, payload)
        return self.request(
            method, path, cookie=cookie, data=data, share_revision=payload["revision"]
        )

    def sign_in_for_protected_action(
        self, handle, *, source_ip, password="synthetic-regression-password"
    ):
        status, _, headers = self.request(
            "POST",
            "/auth/login",
            source_ip=source_ip,
            data={
                "email": f"{handle}@example.com",
                "password": password,
            },
        )
        self.assertEqual(status, 200)
        return headers["Set-Cookie"].split(";", 1)[0]

    def register(self, handle, *, with_username=True, source_ip="127.0.0.1"):
        payload = {
            "email": f"{handle}@example.com",
            "country_code": "FR",
            "password": "synthetic-regression-password",
            "is_youth": False,
            "accepted_terms_version": "1",
        }
        if with_username:
            payload["username"] = handle
        status, response, headers = self.request(
            "POST", "/auth/register", data=payload, source_ip=source_ip
        )
        self.assertEqual(status, 201, response)
        self.assertIn("Set-Cookie", headers)
        return headers["Set-Cookie"].split(";", 1)[0]


class AccountContainmentTests(DisposableAPI, unittest.TestCase):
    def test_operator_containment_revokes_only_the_target_account(self):
        from app.contain_account import contain_account
        from app.models import AuthSession, User
        from app.shared.db.session import SessionLocal
        from sqlalchemy import select

        target_ip = "127.0.0.84"
        target_cookie = self.register("contain_target", source_ip=target_ip)
        other_cookie = self.register("contain_other", source_ip="127.0.0.85")
        email = "contain_target@example.com"
        with SessionLocal() as session:
            target_id = session.scalar(select(User.id).where(User.email == email))
            self.assertIsNotNone(target_id)
            self.assertIsNotNone(
                session.scalar(
                    select(AuthSession.id)
                    .where(AuthSession.user_id == target_id)
                    .limit(1)
                )
            )

        self.assertEqual(self.request("GET", "/rides", cookie=target_cookie)[0], 200)
        self.assertTrue(contain_account(target_id))
        self.assertTrue(contain_account(target_id))
        self.assertEqual(self.request("GET", "/rides", cookie=target_cookie)[0], 401)
        status, _, headers = self.request(
            "POST",
            "/auth/login",
            source_ip=target_ip,
            data={
                "email": email,
                "password": "synthetic-regression-password",
            },
        )
        self.assertEqual(status, 401)
        self.assertNotIn("Set-Cookie", headers)
        self.assertEqual(self.request("GET", "/rides", cookie=other_cookie)[0], 200)
        with SessionLocal() as session:
            target = session.get(User, target_id)
            self.assertIsNotNone(target)
            self.assertFalse(target.is_active)
            self.assertIsNone(
                session.scalar(
                    select(AuthSession.id)
                    .where(AuthSession.user_id == target_id)
                    .limit(1)
                )
            )


class RidePrivacyTests(DisposableAPI, unittest.TestCase):
    def test_saved_ride_management_preserves_ownership_and_blocks_deleted_retries(self):
        owner = self.register('ride_manage_owner', source_ip='127.0.0.100')
        other = self.register('ride_manage_peer', source_ip='127.0.0.101')
        payload = {
            'client_ride_id': 'e2931f52-b2a7-42d2-8dcb-44c385e74df5',
            'title': 'Original ride',
            'start_time': '2025-01-01T12:00:00Z',
            'end_time': '2025-01-01T12:01:00Z',
            'path_data': [[10.0, 20.0, 1735732800000], [10.001, 20.001, 1735732860000]],
        }
        status, original, _ = self.request('POST', '/rides', data=payload, cookie=owner)
        self.assertEqual(status, 201, original)
        endpoint = f"/rides/{original['id']}"
        for method in ('PATCH', 'DELETE'):
            body = {'title': 'Unauthorized'} if method == 'PATCH' else None
            self.assertEqual(self.request(method, endpoint, data=body)[0], 401)
            self.assertEqual(self.request(method, endpoint, data=body, cookie=other)[0], 404)
        for invalid in ({}, {'title': 'x' * 201}, {'title': 42}, {'title': 'a\x00b'}, {'title': 'test', 'path_data': []}):
            self.assertEqual(self.request('PATCH', endpoint, data=invalid, cookie=owner)[0], 422, invalid)
        status, renamed, headers = self.request('PATCH', endpoint, data={'title': '  Renamed & <ride>  '}, cookie=owner)
        self.assertEqual(status, 200, renamed)
        self.assertEqual(renamed['title'], 'Renamed & <ride>')
        self.assertNotIn('path_data', renamed)
        self.assertEqual(headers.get('Cache-Control'), 'no-store')
        self.assertEqual(self.request('GET', endpoint, cookie=owner)[1]['path_data'], original['path_data'])
        status, acknowledged, _ = self.request('POST', '/rides', data=payload, cookie=owner)
        self.assertEqual(status, 201, acknowledged)
        self.assertEqual(acknowledged['title'], renamed['title'])
        self.assertEqual(acknowledged['client_ride_id'], payload['client_ride_id'])
        self.assertEqual(acknowledged['path_data'], original['path_data'])
        self.assertEqual(self.request('PATCH', endpoint, data={'title': None}, cookie=owner)[1]['title'], None)
        self.assertEqual(self.request('DELETE', endpoint, cookie=owner)[0], 204)
        self.assertEqual(self.request('DELETE', endpoint, cookie=owner)[0], 404)
        self.assertEqual(self.request('GET', endpoint, cookie=owner)[0], 404)
        self.assertEqual(self.request('GET', '/rides', cookie=owner)[1]['items'], [])
        self.assertEqual(self.request('POST', '/rides', data=payload, cookie=owner)[0], 409)
        self.assertEqual(self.request('POST', '/rides', data=payload, cookie=other)[0], 201)
        from app.modules.rides.models import DeletedRideKey, FreeRide
        from app.shared.db.session import SessionLocal
        from app.models import User
        account_id = self.request('GET', '/users/me', cookie=owner)[1]['id']
        with SessionLocal() as session:
            owner_uuid = session.get(User, account_id).stable_id
            self.assertIsNotNone(session.get(DeletedRideKey, (owner_uuid, payload['client_ride_id'])))
            self.assertIsNone(session.query(FreeRide).filter_by(user_uuid=owner_uuid).first())
        status, response, _ = self.request('POST', '/auth/reauthenticate', cookie=owner, data={'password': 'synthetic-regression-password'})
        self.assertIn(status, (200, 204), response)
        status, exported, _ = self.request('POST', '/users/me/export', cookie=owner)
        self.assertEqual(status, 200, exported)
        self.assertEqual(exported['rides'], [])
        self.assertEqual(exported['deleted_ride_keys'], [{'client_ride_id': payload['client_ride_id']}])
        status, response, _ = self.request('POST', '/users/me/delete', cookie=owner, data={'confirm': True})
        self.assertEqual(status, 200, response)
        with SessionLocal() as session:
            self.assertIsNone(session.get(DeletedRideKey, (owner_uuid, payload['client_ride_id'])))
        self.assertEqual(self.request('GET', '/rides', cookie=other)[0], 200)

    def test_ride_timestamps_remain_utc_after_storage(self):
        cookie = self.register("ride_utc_owner", source_ip="127.0.0.83")
        payload = {
            "client_ride_id": "e37b0d48-c122-4f96-ac34-81f9a2254a29",
            "start_time": "2025-01-01T17:30:00+05:30",
            "end_time": "2025-01-01T17:31:00+05:30",
            "path_data": [[10.0, 20.0, 1735732800000], [10.001, 20.001, 1735732860000]],
        }
        status, created, _ = self.request("POST", "/rides", data=payload, cookie=cookie)
        self.assertEqual(status, 201, created)
        ride_url = f"/rides/{created['id']}"
        status, detail, _ = self.request("GET", ride_url, cookie=cookie)
        self.assertEqual(status, 200, detail)
        status, page, _ = self.request("GET", "/rides", cookie=cookie)
        self.assertEqual(status, 200, page)
        self.assertEqual([item["id"] for item in page["items"]], [created["id"]])
        status, retry, _ = self.request("POST", "/rides", data=payload, cookie=cookie)
        self.assertEqual(status, 201, retry)
        for response in (created, detail, page["items"][0], retry):
            self.assertEqual(response["id"], created["id"])
            self.assertEqual(response["start_time"], "2025-01-01T12:00:00Z")
            self.assertEqual(response["end_time"], "2025-01-01T12:01:00Z")
            self.assertEqual(response["duration_seconds"], 60)

    def test_ride_list_detail_and_retry_key_are_account_scoped(self):
        owner = self.register("ride_privacy_owner", source_ip="127.0.0.81")
        other = self.register("ride_privacy_other", source_ip="127.0.0.82")
        payload = {
            "client_ride_id": "6b93e44b-293a-45ee-9675-6a32031ca357",
            "title": "Owner ride",
            "start_time": "2025-01-01T12:00:00Z",
            "end_time": "2025-01-01T12:01:00Z",
            "path_data": [[10.0, 20.0, 1735732800000], [10.001, 20.001, 1735732860000]],
        }
        status, original, _ = self.request("POST", "/rides", data=payload, cookie=owner)
        self.assertEqual(status, 201, original)

        def ride_identity(ride):
            return {key: ride[key] for key in ("id", "user_id", "title", "path_data")}

        owner_url = f"/rides/{original['id']}"
        status, fetched, _ = self.request("GET", owner_url, cookie=owner)
        self.assertEqual(status, 200, fetched)
        self.assertEqual(ride_identity(fetched), ride_identity(original))
        self.assertEqual(original["path_data"], payload["path_data"])
        self.assertEqual(
            self.request("GET", "/rides", cookie=other)[:2],
            (200, {"items": [], "next_before": None}),
        )
        self.assertEqual(
            self.request("GET", owner_url, cookie=other)[:2],
            (404, {"detail": "Ride not found"}),
        )
        self.assertEqual(self.request("GET", owner_url)[0], 401)

        other_payload = {
            **payload,
            "title": "Other ride",
            "path_data": [[30.0, 40.0, 1735732800000], [30.001, 40.001, 1735732860000]],
        }
        status, saved, _ = self.request(
            "POST", "/rides", data=other_payload, cookie=other
        )
        self.assertEqual(status, 201, saved)
        self.assertNotEqual(saved["id"], original["id"])
        self.assertNotEqual(saved["user_id"], original["user_id"])
        self.assertEqual(saved["path_data"], other_payload["path_data"])
        status, retried, _ = self.request(
            "POST", "/rides", data=other_payload, cookie=other
        )
        self.assertEqual(status, 201, retried)
        self.assertEqual(ride_identity(retried), ride_identity(saved))
        self.assertEqual(
            self.request("GET", f"/rides/{saved['id']}", cookie=owner)[:2],
            (404, {"detail": "Ride not found"}),
        )

        for cookie, expected in ((owner, original), (other, saved)):
            with self.subTest(ride_id=expected["id"]):
                status, page, _ = self.request("GET", "/rides", cookie=cookie)
                self.assertEqual(status, 200, page)
                self.assertEqual(
                    [ride["id"] for ride in page["items"]], [expected["id"]]
                )
                self.assertNotIn("path_data", page["items"][0])
        self.assertEqual(
            self.request("GET", f"/rides?before={saved['id']}", cookie=other)[0], 400
        )


class RideValidationTests(unittest.TestCase):

    def test_accepts_plausible_track(self):
        from datetime import UTC, datetime, timedelta

        from app.modules.rides.validation import validate_ride_points

        start = datetime(2025, 1, 1, tzinfo=UTC)
        end = start + timedelta(seconds=60)
        start_ms = int(start.timestamp() * 1000)

        points = [
            (48.8566, 2.3522, start_ms),
            (48.8567, 2.3523, start_ms + 60_000),
        ]

        validate_ride_points(points, start, end)

    def test_rejects_invalid_timestamps(self):
        from datetime import UTC, datetime, timedelta

        from app.modules.rides.validation import validate_ride_points

        start = datetime(2025, 1, 1, tzinfo=UTC)
        end = start + timedelta(seconds=60)
        start_ms = int(start.timestamp() * 1000)

        with self.assertRaisesRegex(ValueError, "strictly increasing"):
            validate_ride_points(
                [
                    (48.8566, 2.3522, start_ms),
                    (48.8567, 2.3523, start_ms),
                ],
                start,
                end,
            )

        with self.assertRaisesRegex(ValueError, "time range"):
            validate_ride_points(
                [
                    (48.8566, 2.3522, start_ms - 16_000),
                    (48.8567, 2.3523, start_ms + 1_000),
                ],
                start,
                end,
            )

    def test_rejects_implausibly_fast_gps_jump(self):
        from datetime import UTC, datetime, timedelta

        from app.modules.rides.validation import validate_ride_points

        start = datetime(2025, 1, 1, tzinfo=UTC)
        end = start + timedelta(seconds=60)
        start_ms = int(start.timestamp() * 1000)

        points = [
            (48.8566, 2.3522, start_ms),
            (48.8666, 2.3522, start_ms + 1_000),
        ]

        with self.assertRaisesRegex(ValueError, "implausibly fast"):
            validate_ride_points(points, start, end)

    def test_rejects_rapid_back_and_forth_gps_movement(self):
        from datetime import UTC, datetime, timedelta

        from app.modules.rides.validation import validate_ride_points

        start = datetime(2025, 1, 1, tzinfo=UTC)
        end = start + timedelta(seconds=90)
        start_ms = int(start.timestamp() * 1000)

        points = [
            (0.0, 0.0, start_ms),
            (0.0, 0.0, start_ms + 60_000),
        ]

        for index in range(21):
            timestamp_ms = start_ms + 60_500 + index * 500
            latitude = 0.00018 if index % 2 == 0 else 0.0
            points.append((latitude, 0.0, timestamp_ms))

        with self.assertRaisesRegex(ValueError, "implausibly fast"):
            validate_ride_points(points, start, end)


class EmailVerificationFlowTests(DisposableAPI, unittest.TestCase):
    server_args = ("verification_test_app:app", "--app-dir", "tests")

    def test_containment_invalidates_an_issued_password_reset(self):
        from pathlib import Path

        from app.contain_account import contain_account
        from app.models import PasswordResetChallenge, User
        from app.shared.db.session import SessionLocal
        from sqlalchemy import select

        source_ip = "127.0.0.86"
        handle = "contain_reset"
        cookie = self.register(handle, source_ip=source_ip)
        email = f"{handle}@example.com"
        with SessionLocal() as session:
            user_id = session.scalar(select(User.id).where(User.email == email))
            self.assertIsNotNone(user_id)
        verification_outbox = Path("containment-verification-outbox.txt")
        reset_outbox = Path("containment-reset-outbox.txt")
        pending_outbox = Path("containment-reset-outbox.pending")
        for path in (verification_outbox, reset_outbox, pending_outbox):
            self.assertFalse(path.exists(), f"Unexpected stale test outbox: {path}")
            self.addCleanup(path.unlink, missing_ok=True)

        base = "/auth/email-verification"
        self.assertEqual(
            self.request("POST", f"{base}/request", cookie=cookie, source_ip=source_ip)[
                0
            ],
            204,
        )
        verification_token = verification_outbox.read_text(encoding="ascii")
        self.assertEqual(
            self.request(
                "POST",
                f"{base}/confirm",
                cookie=cookie,
                source_ip=source_ip,
                data={"token": verification_token},
            )[0],
            204,
        )
        reset = "/auth/password-reset"
        status, _, headers = self.request(
            "POST", f"{reset}/request", source_ip=source_ip, data={"email": email}
        )
        self.assertEqual(status, 202)
        self.assertNotIn("Set-Cookie", headers)
        deadline = monotonic() + 4
        while not reset_outbox.exists() and monotonic() < deadline:
            sleep(0.02)
        self.assertTrue(
            reset_outbox.exists(), "The test sender did not capture a reset code"
        )
        reset_token = reset_outbox.read_text(encoding="ascii")
        self.assertTrue(reset_token)
        challenge = select(PasswordResetChallenge).where(
            PasswordResetChallenge.user_id == user_id
        )
        with SessionLocal() as session:
            self.assertIsNotNone(session.scalar(challenge))

        self.assertTrue(contain_account(user_id))
        with SessionLocal() as session:
            self.assertIsNone(session.scalar(challenge))
        status, _, headers = self.request(
            "POST",
            f"{reset}/confirm",
            source_ip=source_ip,
            data={"token": reset_token, "new_password": "synthetic-after-containment"},
        )
        self.assertEqual(status, 400)
        self.assertNotIn("Set-Cookie", headers)

    def test_email_change_is_bound_to_the_requesting_session_and_revokes_other_sessions(self):
        from pathlib import Path
        from datetime import UTC, datetime, timedelta
        from sqlalchemy import select, update
        from app.models import AuthSession, EmailChangeChallenge, User
        from app.shared.db.session import SessionLocal

        source_ip = '127.0.0.223'
        password = 'synthetic-regression-password'
        original = 'email_change_owner@example.com'
        destination = 'email_change_new@example.com'
        owner = self.register('email_change_owner', source_ip=source_ip)
        stranger = self.register('email_change_stranger', source_ip='127.0.0.224')
        taken = self.register('email_change_taken', source_ip='127.0.0.225')
        base = '/auth/email-change'
        outbox = Path('email-change-outbox.txt')

        def login(email):
            return self.request('POST', '/auth/login', source_ip=source_ip, data={'email': email, 'password': password})

        def send(action, payload, cookie=owner):
            return self.request('POST', f'{base}/{action}', source_ip=source_ip, cookie=cookie, data=payload)

        def reauth(cookie):
            self.assertIn(self.request('POST', '/auth/reauthenticate', cookie=cookie, source_ip=source_ip, data={'password': password})[0], (200, 204))

        status, _, headers = login(original)
        self.assertEqual(status, 200)
        other_session = headers['Set-Cookie'].split(';', 1)[0]
        self.assertNotEqual(owner, other_session)
        self.assertEqual(self.request('GET', f'{base}/status', cookie=owner)[:2], (200, {'delivery_available': True}))
        self.assertEqual(self.request('GET', f'{base}/status')[0], 401)
        with SessionLocal() as db:
            account = db.scalar(select(User).where(User.email == original))
            owner_id, owner_uuid = account.id, account.stable_id
            db.execute(update(AuthSession).where(AuthSession.user_id == owner_id).values(auth_time=datetime.now(UTC) - timedelta(minutes=6)))
            db.commit()
        self.assertEqual(send('request', {'email': destination})[0], 403)
        reauth(owner)
        self.assertEqual(send('request', {'email': destination, 'user_id': owner_id})[0], 422)
        self.assertEqual(send('request', {'email': destination})[:2], (204, None))
        token = outbox.read_text(encoding='ascii')
        self.assertEqual(len(token), 43)
        with SessionLocal() as db:
            challenge = db.get(EmailChangeChallenge, owner_id)
            self.assertEqual(challenge.user_uuid, owner_uuid)
            self.assertEqual(challenge.original_email, original)
            self.assertEqual(challenge.email, destination)
            self.assertNotEqual(challenge.token_digest, token)
            self.assertIsNone(challenge.delivery_payload)
        self.assertEqual(self.request('GET', '/users/me', cookie=owner)[1]['email'], original)
        with SessionLocal() as db:
            db.execute(update(AuthSession).where(AuthSession.user_id == owner_id).values(auth_time=datetime.now(UTC) - timedelta(minutes=6)))
            db.commit()
        self.assertEqual(send('confirm', {'token': token})[0], 403)
        reauth(owner)
        reauth(other_session)
        reauth(stranger)
        self.assertEqual(send('confirm', {'token': token}, other_session)[0], 400)
        self.assertEqual(send('confirm', {'token': token}, stranger)[0], 400)
        # A resend supersedes the earlier code even when the new address differs.
        self.assertEqual(send('request', {'email': 'email_change_taken@example.com'})[:2], (204, None))
        conflicting_token = outbox.read_text(encoding='ascii')
        self.assertNotEqual(conflicting_token, token)
        self.assertEqual(send('confirm', {'token': token})[0], 400)
        self.assertEqual(send('confirm', {'token': conflicting_token})[0], 409)
        self.assertEqual(self.request('GET', '/users/me', cookie=taken)[1]['email'], 'email_change_taken@example.com')
        self.assertEqual(self.request('GET', '/users/me', cookie=owner)[1]['email'], original)
        self.assertEqual(send('request', {'email': destination})[:2], (204, None))
        token = outbox.read_text(encoding='ascii')
        self.assertEqual(send('confirm', {'token': token})[:2], (204, None))
        status, account, _ = self.request('GET', '/users/me', cookie=owner)
        self.assertEqual(status, 200)
        self.assertEqual(account['id'], owner_id)
        self.assertEqual(account['email'], destination)
        self.assertEqual(self.request('GET', '/auth/email-verification/status', cookie=owner)[1]['verified'], True)
        self.assertEqual(self.request('GET', '/users/me', cookie=other_session)[0], 401)
        self.assertEqual(send('confirm', {'token': token})[0], 400)
        self.assertEqual(login(original)[0], 401)
        self.assertEqual(login(destination)[0], 200)
        with SessionLocal() as db:
            self.assertIsNone(db.get(EmailChangeChallenge, owner_id))
            self.assertEqual(db.get(User, owner_id).stable_id, owner_uuid)
        # Expiration and session termination must invalidate pending changes,
        # including on SQLite connections without foreign-key cascades.
        stranger_id = self.request('GET', '/users/me', cookie=stranger)[1]['id']
        self.assertEqual(send('request', {'email': destination}, stranger)[:2], (204, None))
        expired_token = outbox.read_text(encoding='ascii')
        with SessionLocal() as db:
            db.execute(update(EmailChangeChallenge).where(EmailChangeChallenge.user_id == stranger_id).values(expires_at=datetime.now(UTC) - timedelta(seconds=1)))
            db.commit()
        self.assertEqual(send('confirm', {'token': expired_token}, stranger)[0], 400)
        self.assertEqual(send('request', {'email': 'email_change_taken@example.com'}, stranger)[:2], (204, None))
        self.assertIn(self.request('POST', '/auth/logout', cookie=stranger, source_ip=source_ip)[0], (200, 204))
        with SessionLocal() as db:
            self.assertIsNone(db.get(EmailChangeChallenge, stranger_id))
        outbox.unlink()

    def test_verify_email_and_recover_password_over_http(self):
        from pathlib import Path

        source_ip = "127.0.0.22"
        cookie = self.register("email_flow_owner", source_ip=source_ip)
        base = "/auth/email-verification"

        def send(method, action, **kwargs):
            return self.request(
                method, f"{base}/{action}", cookie=cookie, source_ip=source_ip, **kwargs
            )

        self.assertEqual(
            send("GET", "status")[:2],
            (
                200,
                {
                    "verified": False,
                    "delivery_available": True,
                },
            ),
        )
        status, body, headers = send("POST", "request")
        self.assertEqual(status, 204)
        self.assertTrue(body is None, "The request response must not contain a body")
        self.assertNotIn("Set-Cookie", headers)
        token = Path("verification-outbox.txt").read_text(encoding="ascii")
        self.assertEqual(send("POST", "confirm", data={"token": token})[0], 204)
        self.assertEqual(
            send("GET", "status")[:2],
            (
                200,
                {
                    "verified": True,
                    "delivery_available": True,
                },
            ),
        )
        self.assertEqual(send("POST", "confirm", data={"token": token})[0], 400)

        email = "email_flow_owner@example.com"
        old_password = "synthetic-regression-password"
        new_password = "synthetic-recovered-password"
        reset = "/auth/password-reset"

        def login(password):
            return self.request(
                "POST",
                "/auth/login",
                source_ip=source_ip,
                data={"email": email, "password": password},
            )

        status, _, headers = login(old_password)
        self.assertEqual(status, 200)
        second_cookie = headers["Set-Cookie"].split(";", 1)[0]
        self.assertNotEqual(cookie, second_cookie)

        def request_reset(address):
            return self.request(
                "POST", f"{reset}/request", source_ip=source_ip, data={"email": address}
            )

        outbox = Path("reset-outbox.txt")
        unknown = request_reset("email_flow_missing@example.com")
        self.assertEqual(unknown[0], 202)
        self.assertFalse(outbox.exists())
        issued = request_reset(email)
        self.assertEqual(issued[:2], unknown[:2])
        self.assertNotIn("Set-Cookie", issued[2])
        deadline = monotonic() + 4
        while not outbox.exists() and monotonic() < deadline:
            sleep(0.02)
        self.assertTrue(outbox.exists(), "The test sender did not capture a reset code")
        reset_token = outbox.read_text(encoding="ascii")
        self.assertNotIn(reset_token, json.dumps(issued[1]))

        def confirm_reset(code):
            return self.request(
                "POST",
                f"{reset}/confirm",
                source_ip=source_ip,
                data={"token": code, "new_password": new_password},
            )

        self.assertEqual(confirm_reset(token)[0], 400)
        status, body, headers = confirm_reset(reset_token)
        self.assertEqual((status, body), (204, None))
        self.assertNotIn("Set-Cookie", headers)
        self.assertEqual(confirm_reset(reset_token)[0], 400)
        for revoked in (cookie, second_cookie):
            self.assertEqual(self.request("GET", "/users/me", cookie=revoked)[0], 401)
        self.assertEqual(login(old_password)[0], 401)
        self.assertEqual(login(new_password)[0], 200)


class FavoriteParkPrivacyTests(DisposableAPI, unittest.TestCase):
    def test_favorites_are_private_and_repeated_saves_do_not_duplicate(self):
        from uuid import uuid4

        from app.models import Skatepark, SkateparkStatus
        from app.shared.db.session import SessionLocal

        suffix = uuid4().hex[:12]
        owner = self.register(f"fav_a_{suffix}", source_ip="127.0.0.81")
        other = self.register(f"fav_b_{suffix}", source_ip="127.0.0.82")
        endpoint = "/users/me/favorite-parks"
        self.assertEqual(self.request("GET", endpoint)[0], 401)

        status, park, _ = self.request(
            "POST",
            "/skateparks/",
            cookie=owner,
            data={
                "name": f"Favorite test {suffix}",
                "latitude": 48.85,
                "longitude": 2.35,
                "country_code": "FR",
            },
        )
        self.assertEqual(status, 201, park)
        park_id = park["id"]
        favorite = f"{endpoint}/{park_id}"
        self.assertEqual(self.request("PUT", favorite, cookie=owner)[0], 404)

        with SessionLocal() as session:
            session.get(Skatepark, park_id).status = SkateparkStatus.verified
            session.commit()

        for _ in range(2):
            status, saved, _ = self.request("PUT", favorite, cookie=owner)
            self.assertEqual(status, 200, saved)
            self.assertEqual(saved["id"], park_id)
        self.assertEqual(self.request("GET", endpoint, cookie=other)[:2], (200, []))
        self.assertEqual(self.request("DELETE", favorite, cookie=other)[0], 204)
        status, saved, _ = self.request("GET", endpoint, cookie=owner)
        self.assertEqual(status, 200, saved)
        self.assertEqual([item["id"] for item in saved], [park_id])
        self.assertEqual(self.request("DELETE", favorite, cookie=owner)[0], 204)
        self.assertEqual(self.request("GET", endpoint, cookie=owner)[:2], (200, []))


class RefreshSessionTests(DisposableAPI, unittest.TestCase):
    def test_refresh_rotates_and_logout_revokes_without_an_access_cookie(self):
        from uuid import uuid4

        handle = f"refresh_{uuid4().hex[:12]}"
        self.register(handle, source_ip="127.0.0.83")
        code, payload, headers = self.request(
            "POST",
            "/auth/login",
            data={
                "email": f"{handle}@example.com",
                "password": "synthetic-regression-password",
            },
            source_ip="127.0.0.83",
        )
        self.assertEqual(code, 200, payload)

        def refresh_cookie(response_headers):
            return next(
                cookie.split(";", 1)[0]
                for cookie in response_headers.get_all("Set-Cookie", [])
                if cookie.split("=", 1)[0].endswith("_refresh")
            )

        first = refresh_cookie(headers)
        code, _, rotated = self.request("POST", "/auth/refresh", cookie=first)
        self.assertEqual(code, 204)
        second = refresh_cookie(rotated)
        self.assertNotEqual(first, second)
        self.assertEqual(self.request("POST", "/auth/refresh", cookie=first)[0], 401)
        self.assertEqual(self.request("POST", "/auth/logout", cookie=second)[0], 200)
        self.assertEqual(self.request("POST", "/auth/refresh", cookie=second)[0], 401)

    def test_forged_refresh_does_not_revoke_session_and_attempts_are_bounded(self):
        from uuid import uuid4

        handle = f"forged_{uuid4().hex[:12]}"
        self.register(handle, source_ip="127.0.0.86")
        status, payload, headers = self.request(
            "POST",
            "/auth/login",
            data={
                "email": f"{handle}@example.com",
                "password": "synthetic-regression-password",
            },
            source_ip="127.0.0.86",
        )
        self.assertEqual(status, 200, payload)
        original = next(
            cookie.split(";", 1)[0]
            for cookie in headers.get_all("Set-Cookie", [])
            if cookie.split("=", 1)[0].endswith("_refresh")
        )
        forged = original[:-1] + ("0" if original[-1] != "0" else "1")
        endpoint = "/auth/refresh"
        for _ in range(120):
            status, _, _ = self.request(
                "POST", endpoint, cookie=forged, source_ip="127.0.0.86"
            )
            self.assertEqual(status, 401)
        status, _, headers = self.request(
            "POST", endpoint, cookie=forged, source_ip="127.0.0.86"
        )
        self.assertEqual(status, 429)
        self.assertGreater(int(headers["Retry-After"]), 0)
        self.assertEqual(
            self.request("POST", endpoint, cookie=original, source_ip="127.0.0.87")[0],
            204,
        )

    def test_spent_refresh_token_revokes_replacement_after_overlap(self):
        from datetime import datetime, timedelta
        from uuid import uuid4

        from app.models import SpentRefreshToken
        from app.shared.db.session import SessionLocal
        from sqlalchemy import update

        handle = f"reuse_{uuid4().hex[:12]}"
        self.register(handle, source_ip="127.0.0.84")
        status, payload, headers = self.request(
            "POST",
            "/auth/login",
            data={
                "email": f"{handle}@example.com",
                "password": "synthetic-regression-password",
            },
            source_ip="127.0.0.84",
        )
        self.assertEqual(status, 200, payload)

        def refresh_cookie(response_headers):
            return next(
                cookie.split(";", 1)[0]
                for cookie in response_headers.get_all("Set-Cookie", [])
                if cookie.split("=", 1)[0].endswith("_refresh")
            )

        original = refresh_cookie(headers)
        status, _, headers = self.request("POST", "/auth/refresh", cookie=original)
        self.assertEqual(status, 204)
        replacement = refresh_cookie(headers)
        session_id = original.split("=", 1)[1].split(".", 1)[0]
        with SessionLocal() as session:
            session.execute(
                update(SpentRefreshToken)
                .where(SpentRefreshToken.session_id == session_id)
                .values(spent_at=datetime.now(UTC) - timedelta(minutes=1))
            )
            session.commit()
        self.assertEqual(self.request("POST", "/auth/refresh", cookie=original)[0], 401)
        self.assertEqual(
            self.request("POST", "/auth/refresh", cookie=replacement)[0], 401
        )


class ResetDeliveryRecoveryTests(DisposableAPI, unittest.TestCase):
    def test_rollback_and_retry_without_real_smtp(self):
        from datetime import datetime, timedelta
        from secrets import token_hex
        from unittest.mock import patch
        from uuid import uuid4

        from app.models import PasswordResetChallenge, User
        from app.modules.auth.password_reset import issue_password_reset
        from app.modules.auth.reset_delivery import (
            delivery_cipher,
            process_reset_delivery,
            stage_reset_delivery,
        )
        from app.shared.mail.smtp import VerificationDeliveryError
        from app.shared.db.unit_of_work import Transaction as UnitOfWork
        from sqlalchemy import select, update

        handle = f"outbox_{uuid4().hex[:12]}"
        email = f"{handle}@example.com"
        self.register(handle, source_ip="127.0.0.85")
        with UnitOfWork() as uow:
            uow.session.execute(
                update(User)
                .where(User.email == email)
                .values(
                    email_verified_at=datetime.now(UTC),
                )
            )
            uow.commit()

        delivery_cipher.cache_clear()
        self.addCleanup(delivery_cipher.cache_clear)
        with patch.dict("os.environ", {"SKATERS_EMAIL_QUEUE_KEY": token_hex(32)}):
            cipher = delivery_cipher()
            for commit in (False, True):
                with UnitOfWork() as uow:
                    challenge = issue_password_reset(email, uow)
                    self.assertIsNotNone(challenge)
                    stage_reset_delivery(uow, cipher, challenge[1])
                    if commit:
                        uow.commit()
                if not commit:
                    with UnitOfWork() as uow:
                        self.assertIsNone(
                            uow.session.scalar(
                                select(PasswordResetChallenge.user_id).where(
                                    PasswordResetChallenge.email == email
                                )
                            )
                        )

            def fail_smtp(_recipient, _code):
                raise VerificationDeliveryError("Synthetic SMTP failure")

            self.assertTrue(process_reset_delivery(fail_smtp))
            with UnitOfWork() as uow:
                job = uow.session.scalar(
                    select(PasswordResetChallenge).where(
                        PasswordResetChallenge.email == email
                    )
                )
                self.assertIsNotNone(job)
                self.assertEqual(job.delivery_attempts, 1)
                self.assertTrue(bool(job.delivery_payload))
                job.delivery_due_at = datetime.now(UTC) - timedelta(seconds=1)
                uow.commit()

            delivered = []

            def fake_smtp(recipient, code):
                self.assertEqual(recipient, email)
                self.assertTrue(
                    code == challenge[1],
                    "Delivered code differs from the staged challenge",
                )
                delivered.append(recipient)

            self.assertTrue(process_reset_delivery(fake_smtp))
            self.assertFalse(process_reset_delivery(fake_smtp))
            self.assertEqual(delivered, [email])
            with UnitOfWork() as uow:
                job = uow.session.scalar(
                    select(PasswordResetChallenge).where(
                        PasswordResetChallenge.email == email
                    )
                )
                self.assertIsNotNone(job)
                self.assertTrue(
                    job.delivery_payload is None
                    and job.delivery_due_at is None
                    and job.delivery_attempts is None,
                    "Delivered job was not cleared",
                )


class SecurityAPITests(DisposableAPI, unittest.TestCase):
    def test_skatepark_approval_requires_admin_and_exact_payload(self):
        import os
        import sqlite3
        from contextlib import closing
        from pathlib import Path
        from secrets import token_hex
        from time import time

        from app.modules.auth import admin_mfa

        scratch = Path.cwd()
        database = scratch / "security-tests.db"
        self.assertTrue(scratch.name.startswith("skaters-security-tests-"))
        self.assertEqual(os.environ.get("DATABASE_URL"), f"sqlite:///{database}")

        source_ip = "127.0.0.9"
        submitter = self.register(
            "regression_moderation_submitter", with_username=False, source_ip=source_ip
        )
        self.register(
            "regression_moderation_admin", with_username=False, source_ip=source_ip
        )
        credentials = {
            "email": "regression_moderation_admin@example.com",
            "password": "synthetic-regression-password",
        }

        class PrivateAPI(DisposableAPI, unittest.TestCase):
            server_args = ("private_console_test_app:app", "--app-dir", "tests")
            origin = "https://console-security-tests.invalid"
            server_env = {
                **os.environ,
                "SKATERS_SERVICE_SURFACE": "private",
                "ADMIN_API_ENABLED": "true",
                "COOKIE_SECURE": "true",
                "COOKIE_SAMESITE": "strict",
                "SKATERS_SHARED_AUTH_LIMITS": "1",
                "SECRET_KEY": token_hex(32),
                "CORS_ORIGINS": json.dumps([origin]),
                "PUBLIC_REGISTRATION_ENABLED": "false",
                "YOUTH_REGISTRATION_ENABLED": "false",
                "LIVE_LOCATION_ENABLED": "false",
                "MEETUPS_ENABLED": "false",
                "GUARDIAN_PAIRING_ENABLED": "false",
            }

        self.addCleanup(PrivateAPI.doClassCleanups)
        PrivateAPI.setUpClass()
        private_request = PrivateAPI.request

        def login(*, private=False, **fields):
            request = private_request if private else self.request
            return request(
                "POST",
                "/auth/login",
                source_ip=source_ip,
                data={**credentials, **fields},
            )

        def cookie(headers, *, refresh=False):
            return next(
                value.split(";", 1)[0]
                for value in headers.get_all("Set-Cookie", [])
                if value.split("=", 1)[0].endswith("_refresh") == refresh
            )

        status, _, headers = login()
        self.assertEqual(status, 200)
        old_access, old_refresh = cookie(headers), cookie(headers, refresh=True)
        secret = b"12345678901234567890"
        with (
            closing(
                sqlite3.connect(f"{database.as_uri()}?mode=rw", uri=True)
            ) as connection,
            connection,
        ):
            user_id, user_uuid = connection.execute(
                "SELECT id, stable_id FROM users WHERE email = ?", (credentials["email"],)
            ).fetchone()
            updated = connection.execute(
                "UPDATE users SET is_superuser = 1 WHERE id = ?", (user_id,)
            )
            self.assertEqual(updated.rowcount, 1)
            connection.execute(
                "INSERT INTO admin_mfa (user_id, user_uuid, encrypted_secret, last_used_step) VALUES (?, ?, ?, ?)",
                (user_id, user_uuid, admin_mfa.encrypt_secret(user_id, secret), -1),
            )

        self.assertEqual(
            self.request("GET", "/admin/skateparks/pending", cookie=old_access)[0], 404
        )
        self.assertEqual(self.request("GET", "/users/me", cookie=old_access)[0], 401)
        self.assertEqual(private_request("GET", "/admin/skateparks/pending", cookie=old_access)[0], 401)
        self.assertEqual(private_request("POST", "/auth/refresh", cookie=old_refresh)[0], 401)
        self.assertEqual(
            self.request(
                "POST", "/auth/refresh", cookie=old_refresh, source_ip=source_ip
            )[0],
            401,
        )
        status, _, headers = login()
        self.assertEqual(status, 401)
        self.assertNotIn("Set-Cookie", headers)
        status, _, headers = login(private=True)
        self.assertEqual(status, 422)
        self.assertNotIn("Set-Cookie", headers)
        step = int(time()) // admin_mfa.STEP_SECONDS
        code = admin_mfa._totp(secret, step)
        status, _, headers = login(private=True, authenticator_code=code)
        self.assertEqual(status, 200)
        self.assertTrue(cookie(headers).startswith("__Host-skaters_console_session="))
        status, _, refreshed = private_request(
            "POST",
            "/auth/refresh",
            cookie=cookie(headers, refresh=True),
            source_ip=source_ip,
        )
        self.assertEqual(status, 204)
        admin = cookie(refreshed)
        self.assertEqual(self.request("GET", "/users/me", cookie=admin)[0], 401)
        self.assertEqual(self.request("POST", "/auth/refresh", cookie=cookie(refreshed, refresh=True))[0], 401)
        status, _, headers = login(private=True, authenticator_code=code)
        self.assertEqual(status, 401)
        self.assertNotIn("Set-Cookie", headers)

        status, park, _ = self.request(
            "POST",
            "/skateparks/",
            cookie=submitter,
            data={
                "name": "Synthetic Moderation Park",
                "latitude": 45,
                "longitude": 4,
            },
        )
        self.assertEqual(status, 201)
        self.assertEqual(park["status"], "pending")
        park_id = park["id"]
        path = f"/admin/skateparks/{park_id}/status"
        approval = {"status": "verified"}
        self.assertEqual(self.request("PATCH", path, data=approval)[0], 404)
        self.assertEqual(private_request("PATCH", path, data=approval)[0], 401)
        self.assertEqual(
            private_request("PATCH", path, cookie=submitter, data=approval)[0], 401
        )
        self.assertEqual(
            private_request(
                "PATCH",
                path,
                cookie=admin,
                data={**approval, "name": "Unexpected rename"},
            )[0],
            422,
        )

        status, pending, _ = private_request(
            "GET", "/admin/skateparks/pending", cookie=admin
        )
        self.assertEqual(status, 200)
        self.assertIn(park_id, [item["id"] for item in pending])
        status, approved, _ = private_request("PATCH", path, cookie=admin, data=approval)
        self.assertEqual(status, 200)
        self.assertEqual(approved["status"], "verified")
        self.assertEqual(approved["name"], park["name"])
        status, public_parks, _ = self.request(
            "GET", "/skateparks/?south=44&west=3&north=46&east=5"
        )
        self.assertEqual(status, 200, public_parks)
        self.assertIn(park_id, [item["id"] for item in public_parks])

        # Successful async check-in must persist the visit and account reward.
        status, before, _ = self.request("GET", "/users/me", cookie=submitter)
        self.assertEqual(status, 200, before)
        checkin_path = f"/skateparks/{park_id}/checkin"
        coordinates = {"latitude": 45, "longitude": 4, "accuracy": 10}
        status, checkin, _ = self.request(
            "POST", checkin_path, cookie=submitter, data=coordinates
        )
        self.assertEqual(status, 200, checkin)
        self.assertEqual(checkin["skatepark_id"], park_id)
        self.assertGreater(checkin["id"], 0)
        self.assertEqual(
            self.request("POST", checkin_path, cookie=submitter, data=coordinates)[0],
            429,
        )
        status, after, _ = self.request("GET", "/users/me", cookie=submitter)
        self.assertEqual(status, 200, after)
        self.assertEqual(after["profile"]["skate_cred"], before["profile"]["skate_cred"] + 10)
        status, activity, _ = self.request(
            "GET", f"/users/me/park-activity?park_id={park_id}", cookie=submitter
        )
        self.assertEqual(status, 200, activity)
        self.assertEqual(activity["visit_counts"].get(str(park_id)), 1)
        status, logbook, _ = self.request("GET", "/users/me/logbook", cookie=submitter)
        self.assertEqual(status, 200, logbook)
        entry = next(item for item in logbook if item["park"]["id"] == park_id)
        self.assertEqual(entry["total_visits"], 1)
        activity_path = f"/users/me/park-activity?park_id={park_id}"
        self.assertEqual(private_request("GET", activity_path, cookie=admin)[0], 404)
        self.assertEqual(self.request("GET", activity_path, cookie=admin)[0], 401)
        other = self.register("moderation_other", source_ip="127.0.0.91")
        status, private_activity, _ = self.request("GET", activity_path, cookie=other)
        self.assertEqual(status, 200, private_activity)
        self.assertEqual(private_activity["visit_counts"].get(str(park_id), 0), 0)

        # Corrections are private and do not mutate a park before review.
        report_path = f'/skateparks/{park_id}/corrections'
        queue_path = '/admin/skateparks/corrections'
        suggestion = {'category': 'wrong_name', 'suggested_name': 'Synthetic Corrected Park', 'note': 'Synthetic private correction note'}
        self.assertEqual(self.request('POST', report_path, data=suggestion)[0], 401)
        self.assertEqual(self.request('POST', report_path, cookie=submitter, data={**suggestion, 'attachment': 'invalid'})[0], 422)
        self.assertEqual(self.request('POST', report_path, cookie=submitter, data={'category': 'wrong_location', 'suggested_latitude': 45})[0], 422)
        self.assertEqual(self.request('POST', report_path, cookie=submitter, data=suggestion)[0], 204)
        self.assertEqual(self.request('POST', report_path, cookie=submitter, data=suggestion)[0], 409)
        self.assertEqual(self.request('POST', report_path, cookie=other, data={'category': 'closed_or_demolished'})[0], 204)
        self.assertEqual(self.request('GET', queue_path, cookie=submitter)[0], 404)
        self.assertEqual(private_request('GET', queue_path, cookie=submitter)[0], 401)
        status, unchanged, _ = self.request('GET', f'/skateparks/{park_id}')
        self.assertEqual(status, 200)
        self.assertEqual(unchanged['name'], park['name'])
        self.assertNotIn('note', unchanged)
        status, reports, headers = private_request('GET', queue_path, cookie=admin)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get('Cache-Control'), 'no-store')
        name_issue = next(item for item in reports if item['park']['id'] == park_id and item['category'] == 'wrong_name')
        close_issue = next(item for item in reports if item['park']['id'] == park_id and item['category'] == 'closed_or_demolished')
        self.assertEqual(name_issue['note'], suggestion['note'])
        self.assertNotIn('user_id', name_issue)
        self.assertNotIn('user_uuid', name_issue)
        self.assertFalse(name_issue['stale'])
        decision_path = f"{queue_path}/{name_issue['id']}/resolve"
        self.assertEqual(private_request('POST', decision_path, cookie=admin, data={'action': 'apply', 'listing_state': 'closed'})[0], 422)
        self.assertEqual(private_request('POST', decision_path, cookie=admin, data={'action': 'apply', 'name': suggestion['suggested_name']})[0], 204)
        self.assertEqual(private_request('POST', decision_path, cookie=admin, data={'action': 'dismiss'})[0], 404)
        stale_path = f"{queue_path}/{close_issue['id']}/resolve"
        self.assertEqual(private_request('POST', stale_path, cookie=admin, data={'action': 'apply', 'listing_state': 'closed'})[0], 409)
        self.assertEqual(private_request('POST', stale_path, cookie=admin, data={'action': 'dismiss'})[0], 204)
        self.assertEqual(self.request('POST', report_path, cookie=other, data={'category': 'closed_or_demolished'})[0], 204)
        status, reports, _ = private_request('GET', queue_path, cookie=admin)
        self.assertEqual(status, 200)
        closure = next(item for item in reports if item['park']['id'] == park_id)
        self.assertEqual(private_request('POST', f"{queue_path}/{closure['id']}/resolve", cookie=admin, data={'action': 'apply', 'listing_state': 'closed'})[0], 204)
        status, corrected, _ = self.request('GET', f'/skateparks/{park_id}')
        self.assertEqual(status, 200)
        self.assertEqual(corrected['id'], park_id)
        self.assertEqual(corrected['name'], suggestion['suggested_name'])
        self.assertEqual(corrected['listing_state'], 'closed')
        self.assertEqual(self.request('POST', checkin_path, cookie=other, data=coordinates)[0], 409)
        status, logbook, _ = self.request('GET', '/users/me/logbook', cookie=submitter)
        self.assertEqual(status, 200)
        self.assertEqual(next(item for item in logbook if item['park']['id'] == park_id)['total_visits'], 1)

        from app.modules.auth.password_reset import issue_password_reset
        from app.shared.db.unit_of_work import Transaction as UnitOfWork

        with (
            closing(
                sqlite3.connect(f"{database.as_uri()}?mode=rw", uri=True)
            ) as connection,
            connection,
        ):
            connection.execute(
                "UPDATE users SET email_verified_at = CURRENT_TIMESTAMP WHERE id = ?",
                (user_id,),
            )
        with UnitOfWork() as uow:
            challenge = issue_password_reset(credentials["email"], uow)
            self.assertIsNotNone(challenge)
            _, reset_token = challenge
            uow.commit()
        new_password = "synthetic-moderator-recovered-password"
        status, _, headers = self.request(
            "POST",
            "/auth/password-reset/confirm",
            source_ip=source_ip,
            data={"token": reset_token, "new_password": new_password},
        )
        self.assertEqual(status, 204)
        self.assertNotIn("Set-Cookie", headers)
        self.assertEqual(
            private_request("GET", "/admin/skateparks/pending", cookie=admin)[0], 401
        )
        self.assertEqual(
            private_request(
                "POST",
                "/auth/refresh",
                cookie=cookie(refreshed, refresh=True),
                source_ip=source_ip,
            )[0],
            401,
        )
        status, _, headers = login(password=new_password)
        self.assertEqual(status, 401)
        self.assertNotIn("Set-Cookie", headers)
        status, _, headers = login(private=True, password=new_password)
        self.assertEqual(status, 422)
        self.assertNotIn("Set-Cookie", headers)
        fresh_step = max(step + 1, int(time()) // admin_mfa.STEP_SECONDS)
        status, _, headers = login(
            private=True,
            password=new_password,
            authenticator_code=admin_mfa._totp(secret, fresh_step),
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            private_request("GET", "/admin/skateparks/pending", cookie=cookie(headers))[0],
            200,
        )

    def test_skatepark_submission_validates_coordinates_and_keeps_review_required(self):
        cookie = self.register("regression_park", source_ip="127.0.0.8")
        path = "/skateparks/"
        valid = {"name": "Synthetic Regression Park", "latitude": 48, "longitude": 2.35}
        for changes in (
            {"latitude": "48"},
            {"longitude": True},
            {"latitude": -91},
            {"longitude": 181},
            {"status": "verified"},
        ):
            with self.subTest(changes=changes):
                status, _, _ = self.request(
                    "POST", path, cookie=cookie, data={**valid, **changes}
                )
                self.assertEqual(status, 422)
        status, park, _ = self.request("POST", path, cookie=cookie, data=valid)
        self.assertEqual(status, 201)
        self.assertEqual(park["status"], "pending")
        status, public_parks, _ = self.request(
            "GET", "/skateparks/?south=47&west=1&north=49&east=4"
        )
        self.assertEqual(status, 200, public_parks)
        self.assertNotIn(park["id"], [item["id"] for item in public_parks])

    def test_checkin_removal_reconciles_owned_history_and_preserves_cooldown(self):
        from concurrent.futures import ThreadPoolExecutor
        from datetime import UTC, datetime, timedelta
        from uuid import UUID

        from app.models import CheckIn, GuardianLink, LogbookVisit, Profile, Skatepark, SkateparkStatus, User
        from app.modules.users.public import purge_expired_check_in_cooldowns
        from app.shared.db.session import SessionLocal
        from sqlalchemy import select

        owner = self.register('checkin_remove_owner', source_ip='127.0.0.103')
        other = self.register('checkin_remove_peer', source_ip='127.0.0.104')
        owner_id = self.request('GET', '/users/me', cookie=owner)[1]['id']
        other_id = self.request('GET', '/users/me', cookie=other)[1]['id']
        with SessionLocal.begin() as session:
            park = Skatepark(name='Synthetic visit removal regression', latitude=33.12345, longitude=-117.12345, status=SkateparkStatus.verified, country_code='US')
            session.add(park)
            session.flush()
            park_id = park.id
            owner_uuid = session.get(User, owner_id).stable_id
            other_uuid = session.get(User, other_id).stable_id
        endpoint = f'/skateparks/{park_id}/checkin'
        visits_url = f'/skateparks/{park_id}/checkins'
        gps = {'latitude': 33.12345, 'longitude': -117.12345, 'accuracy': 5}
        status, first, _ = self.request('POST', endpoint, cookie=owner, data=gps)
        self.assertEqual(status, 200, first)
        first_uuid = UUID(first['stable_id'])
        # Age the first visit so the second passes the existing cooldown.
        past = datetime.now(UTC) - timedelta(minutes=20)
        with SessionLocal.begin() as session:
            session.get(CheckIn, first['id']).timestamp = past
            aggregate = session.get(LogbookVisit, (owner_id, park_id))
            aggregate.first_visit = aggregate.last_visit = past
            profile = session.scalar(select(Profile).where(Profile.user_id == owner_id))
            profile.skate_cred = 90
        status, latest, _ = self.request('POST', endpoint, cookie=owner, data=gps)
        self.assertEqual(status, 200, latest)
        latest_uuid = UUID(latest['stable_id'])
        self.assertEqual(self.request('GET', '/users/me', cookie=owner)[1]['profile']['level'], 2)
        # Simulate the persisted reference of an explicitly shared youth visit.
        with SessionLocal.begin() as session:
            session.get(User, owner_id).is_youth = True
            session.add(GuardianLink(skater_id=owner_id, skater_uuid=owner_uuid, guardian_id=other_id, guardian_uuid=other_uuid, confirmed=True, shared_check_in_id=latest['id'], shared_check_in_uuid=latest_uuid))
        status, page, headers = self.request('GET', visits_url + '?limit=1', cookie=owner)
        self.assertEqual(status, 200, page)
        self.assertEqual(headers.get('Cache-Control'), 'no-store')
        self.assertEqual([row['stable_id'] for row in page['items']], [latest['stable_id']])
        self.assertIsNotNone(page['next_before'])
        next_url = visits_url + '?limit=1&before=' + page['next_before']
        status, following, _ = self.request('GET', next_url, cookie=owner)
        self.assertEqual(status, 200, following)
        self.assertEqual([row['stable_id'] for row in following['items']], [first['stable_id']])
        self.assertEqual(self.request('GET', next_url, cookie=other)[0], 400)
        self.assertEqual(self.request('GET', visits_url, cookie=other)[1]['items'], [])
        self.assertEqual(self.request('GET', visits_url)[0], 401)
        self.assertEqual(self.request('GET', visits_url + '?limit=51', cookie=owner)[0], 422)
        self.assertEqual(self.request('GET', visits_url + '?limit=1&limit=2', cookie=owner)[0], 400)
        delete_url = f"/skateparks/checkins/{latest['stable_id']}"
        self.assertEqual(self.request('DELETE', delete_url)[0], 401)
        self.assertEqual(self.request('DELETE', delete_url, cookie=other)[0], 404)
        self.assertEqual(self.request('DELETE', '/skateparks/checkins/invalid', cookie=owner)[0], 422)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.request('DELETE', delete_url, cookie=owner)[0], range(2)))
        self.assertEqual(sorted(results), [204, 404])
        with SessionLocal() as session:
            self.assertIsNone(session.get(CheckIn, latest['id']))
            aggregate = session.get(LogbookVisit, (owner_id, park_id))
            self.assertEqual(aggregate.visit_count, 1)
            self.assertEqual(aggregate.first_visit, aggregate.last_visit)
            profile = session.scalar(select(Profile).where(Profile.user_id == owner_id))
            self.assertEqual(profile.skate_cred, 90)
            self.assertEqual(profile.level, 1)
            self.assertEqual(profile.last_check_in_uuid, first_uuid)
            self.assertEqual(profile.last_check_in_id, first['id'])
            self.assertIsNotNone(profile.check_in_cooldown_until)
            guardian = session.get(GuardianLink, owner_id)
            self.assertTrue(guardian.confirmed)
            self.assertIsNone(guardian.shared_check_in_id)
            self.assertIsNone(guardian.shared_check_in_uuid)
        self.assertEqual(self.request('POST', endpoint, cookie=owner, data=gps)[0], 429)
        self.assertEqual(self.request('DELETE', f'/skateparks/checkins/{first_uuid}', cookie=owner)[0], 204)
        self.assertEqual(self.request('GET', visits_url, cookie=owner)[1]['items'], [])
        self.assertEqual(self.request('GET', '/users/me/logbook', cookie=owner)[1], [])
        self.assertEqual(self.request('POST', endpoint, cookie=owner, data=gps)[0], 429)
        with SessionLocal.begin() as session:
            self.assertIsNone(session.get(LogbookVisit, (owner_id, park_id)))
            profile = session.scalar(select(Profile).where(Profile.user_id == owner_id))
            self.assertEqual(profile.skate_cred, 80)
            self.assertIsNone(profile.last_check_in_id)
            self.assertIsNone(profile.last_check_in_uuid)
            profile.check_in_cooldown_until = datetime.now(UTC) - timedelta(seconds=1)
            session.flush()
            purge_expired_check_in_cooldowns(session, datetime.now(UTC))
        with SessionLocal() as session:
            profile = session.scalar(select(Profile).where(Profile.user_id == owner_id))
            self.assertIsNone(profile.check_in_cooldown_until)
        self.assertEqual(self.request('POST', endpoint, cookie=owner, data=gps)[0], 200)

    def test_checkin_requires_bounded_json_numbers_and_no_extra_fields(self):
        cookie = self.register("regression_checkin", source_ip="127.0.0.3")
        path = "/skateparks/2147483647/checkin"
        valid = {"latitude": 48.85, "longitude": 2.35, "accuracy": 5}
        for changes in (
            {"user_id": 1},
            {"latitude": "48.85"},
            {"longitude": True},
            {"accuracy": "5"},
            {"accuracy": False},
            {"accuracy": 0},
            {"latitude": 91},
            {"longitude": -181},
        ):
            with self.subTest(changes=changes):
                status, _, _ = self.request(
                    "POST", path, cookie=cookie, data={**valid, **changes}
                )
                self.assertEqual(status, 422)
        status, _, _ = self.request("POST", path, cookie=cookie, data=valid)
        self.assertEqual(status, 404)

    def test_profile_update_does_not_require_username_or_allow_role_changes(self):
        cookie = self.register(
            "regression_profile", with_username=False, source_ip="127.0.0.7"
        )
        path = "/users/me"
        status, _, _ = self.request(
            "PUT",
            path,
            cookie=cookie,
            data={
                "country_code": "US",
                "is_superuser": True,
            },
        )
        self.assertEqual(status, 422)
        status, user, _ = self.request("GET", path, cookie=cookie)
        self.assertEqual(status, 200)
        self.assertIs(user["is_superuser"], False)
        self.assertEqual(user["profile"]["country_code"], "FR")
        for country in ("US", None):
            with self.subTest(country=country):
                status, profile, _ = self.request(
                    "PUT", path, cookie=cookie, data={"country_code": country}
                )
                self.assertEqual(status, 200)
                self.assertEqual(profile["country_code"], country)
                self.assertIsNone(profile["username"])

    def test_registration_requires_current_terms_and_records_acceptance(self):
        from datetime import UTC, datetime

        from app.models import User
        from app.shared.db.session import SessionLocal
        from sqlalchemy import select

        source_ip = "127.0.0.95"
        credentials = {
            "email": "regression_terms@example.com",
            "password": "synthetic-regression-password",
            "is_youth": False,
        }
        for fields in ({}, {"accepted_terms_version": False}, {"accepted_terms_version": True}, {"accepted_terms_version": 1}, {"accepted_terms_version": "0"}, {"accepted_terms_version": "2"}, {"accepted_terms_version": None}):
            status, _, headers = self.request("POST", "/auth/register", data={**credentials, **fields}, source_ip=source_ip)
            self.assertEqual(status, 422, fields)
            self.assertNotIn("Set-Cookie", headers)
        with SessionLocal() as session:
            self.assertIsNone(session.scalar(select(User.id).where(User.email == credentials["email"])))
        status, user, headers = self.request("POST", "/auth/register", data={**credentials, "accepted_terms_version": "1"}, source_ip=source_ip)
        self.assertEqual(status, 201, user)
        with SessionLocal() as session:
            account = session.get(User, user["id"])
            self.assertEqual(account.terms_version, "1")
            self.assertIsNotNone(account.terms_accepted_at)
            accepted_at = account.terms_accepted_at
            if accepted_at.tzinfo is None:
                accepted_at = accepted_at.replace(tzinfo=UTC)
            self.assertLessEqual(accepted_at, datetime.now(UTC))
        cookie = headers["Set-Cookie"].split(";", 1)[0]
        # Registration does not establish recent authentication for sensitive operations.
        status, payload, _ = self.request("POST", "/auth/reauthenticate", cookie=cookie, data={"password": credentials["password"]}, source_ip=source_ip)
        self.assertIn(status, (200, 204), payload)
        status, document, _ = self.request("POST", "/users/me/export", cookie=cookie, source_ip=source_ip)
        self.assertEqual(status, 200, document)
        self.assertEqual(document["account"]["terms_version"], "1")
        self.assertIsNotNone(document["account"]["terms_accepted_at"])

    def test_minimal_signup_requires_explicit_account_type(self):
        credentials = {
            "email": "regression_minimal@example.com",
            "password": "synthetic-regression-password",
        }
        for payload in (credentials, {**credentials, "is_youth": "false", "accepted_terms_version": "1"}):
            status, _, headers = self.request("POST", "/auth/register", data=payload)
            self.assertEqual(status, 422)
            self.assertNotIn("Set-Cookie", headers)
        status, user, headers = self.request(
            "POST", "/auth/register", data={**credentials, "is_youth": True, "accepted_terms_version": "1"}
        )
        self.assertEqual(status, 201)
        self.assertIs(user["is_youth"], True)
        self.assertIsNone(user["profile"]["username"])
        self.assertIsNone(user["profile"]["country_code"])
        cookie = headers["Set-Cookie"].split(";", 1)[0]
        self.assertEqual(self.request("GET", "/users/me", cookie=cookie)[0], 200)
        self.assertEqual(
            self.request(
                "POST",
                "/friends/request",
                cookie=cookie,
                data={"username": "regression_recipient"},
            )[0],
            403,
        )

    def test_guardian_without_username_does_not_consume_invitation(self):
        def signup(handle, *, is_youth):
            status, _, headers = self.request(
                "POST",
                "/auth/register",
                source_ip="127.0.0.2",
                data={
                    "email": f"{handle}@example.com",
                    "password": "synthetic-regression-password",
                    "is_youth": is_youth,
                    "accepted_terms_version": "1",
                },
            )
            self.assertEqual(status, 201)
            return headers["Set-Cookie"].split(";", 1)[0]

        skater = signup("pairing_skater", is_youth=True)
        guardian = signup("pairing_guardian", is_youth=False)
        status, invitation, _ = self.request("POST", "/guardians/invite", cookie=skater)
        self.assertEqual(status, 201)
        claim = {"code": invitation["code"]}
        self.assertEqual(
            self.request("POST", "/guardians/claim", cookie=guardian, data=claim)[0],
            409,
        )
        self.assertEqual(
            self.request(
                "PUT",
                "/users/me",
                cookie=guardian,
                data={"username": "pairing_guardian"},
            )[0],
            200,
        )
        self.assertEqual(
            self.request("POST", "/guardians/claim", cookie=guardian, data=claim)[0],
            200,
        )
        status, pairings, _ = self.request("GET", "/guardians", cookie=skater)
        self.assertEqual(status, 200)
        self.assertEqual(len(pairings), 1)
        self.assertEqual(pairings[0]["status"], "pending")
        skater = self.sign_in_for_protected_action(
            "pairing_skater",
            source_ip="127.0.0.2",
            password="synthetic-regression-password",
        )
        status, pairing, _ = self.request(
            "POST",
            "/guardians/confirm",
            cookie=skater,
            data={
                "code": pairings[0]["request_id"],
                "username": "pairing_guardian",
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(pairing["status"], "linked")

        from app.modules.skateparks.models import Skatepark, SkateparkStatus
        from app.shared.db.session import SessionLocal

        status, guardian_profile, _ = self.request("GET", "/users/me", cookie=guardian)
        self.assertEqual(status, 200, guardian_profile)
        guardian_id = guardian_profile["id"]
        status, skater_profile, _ = self.request("GET", "/users/me", cookie=skater)
        self.assertEqual(status, 200, skater_profile)
        skater_id = skater_profile["id"]
        status, park, _ = self.request(
            "POST", "/skateparks/", cookie=guardian,
            data={"name": "Synthetic Guardian UUID Park", "latitude": 12.34, "longitude": 56.78},
        )
        self.assertEqual(status, 201, park)
        with SessionLocal.begin() as session:
            session.get(Skatepark, park["id"]).status = SkateparkStatus.verified
        checkin_path = f"/skateparks/{park['id']}/checkin"
        position = {"latitude": 12.34, "longitude": 56.78, "accuracy": 10}
        status, guardian_visit, _ = self.request("POST", checkin_path, cookie=guardian, data=position)
        self.assertEqual(status, 200, guardian_visit)
        status, skater_visit, _ = self.request("POST", checkin_path, cookie=skater, data=position)
        self.assertEqual(status, 200, skater_visit)
        status, visible, _ = self.request("GET", "/guardians", cookie=guardian)
        self.assertEqual(status, 200, visible)
        self.assertIsNone(visible[0]["check_in"])
        self.assertEqual(self.request(
            "POST", "/guardians/check-in", cookie=skater,
            data={"guardian_id": guardian_id, "check_in_id": guardian_visit["id"]},
        )[0], 404)
        self.assertEqual(self.request(
            "POST", "/guardians/check-in", cookie=guardian,
            data={"guardian_id": guardian_id, "check_in_id": skater_visit["id"]},
        )[0], 403)
        status, shared, _ = self.request(
            "POST", "/guardians/check-in", cookie=skater,
            data={"guardian_id": guardian_id, "check_in_id": skater_visit["id"]},
        )
        self.assertEqual(status, 200, shared)
        self.assertEqual(shared["park_name"], park["name"])
        status, visible, _ = self.request("GET", "/guardians", cookie=guardian)
        self.assertEqual(status, 200, visible)
        self.assertEqual(visible[0]["check_in"], shared)
        self.assertEqual(self.request("DELETE", f"/guardians/{skater_id}", cookie=skater)[0], 204)
        self.assertEqual(self.request("GET", "/guardians", cookie=guardian)[:2], (200, []))

    def test_login_ip_budget_applies_across_email_addresses(self):
        def login(index, source_ip):
            return self.request(
                "POST",
                "/auth/login",
                source_ip=source_ip,
                data={
                    "email": f"login_budget_{index}@example.com",
                    "password": "synthetic-regression-password",
                },
            )

        for index in range(30):
            with self.subTest(index=index):
                self.assertEqual(login(index, "127.0.0.4")[0], 401)
        status, _, headers = login(30, "127.0.0.4")
        self.assertEqual(status, 429)
        self.assertGreater(int(headers["Retry-After"]), 0)
        self.assertNotIn("Set-Cookie", headers)
        self.assertEqual(login(30, "127.0.0.5")[0], 401)

    def test_session_cap_holds_when_logins_overlap(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier

        source_ip = "127.0.0.16"
        first = self.register("session_cap_parallel", source_ip=source_ip)

        def login():
            status, _, headers = self.request(
                "POST",
                "/auth/login",
                source_ip=source_ip,
                data={
                    "email": "session_cap_parallel@example.com",
                    "password": "synthetic-regression-password",
                },
            )
            self.assertEqual(status, 200)
            return headers["Set-Cookie"].split(";", 1)[0]

        cookies = [first, *(login() for _ in range(3))]
        for cookie in cookies:
            self.assertEqual(self.request("GET", "/users/me", cookie=cookie)[0], 200)

        ready = Barrier(3, timeout=5)

        def concurrent_login():
            ready.wait()
            return login()

        with ThreadPoolExecutor(max_workers=3) as pool:
            futures = [pool.submit(concurrent_login) for _ in range(3)]
            new_cookies = [future.result() for future in futures]

        cookies.extend(new_cookies)
        self.assertEqual(len(set(cookies)), 7)
        statuses = [
            self.request("GET", "/users/me", cookie=cookie)[0] for cookie in cookies
        ]
        self.assertEqual(statuses, [401, 401, 200, 200, 200, 200, 200])

    def test_session_cap_revokes_earliest_expiry_only_for_signing_in_account(self):
        source_ip = "127.0.0.15"
        first = self.register("session_cap_owner", source_ip=source_ip)
        other = self.register("session_cap_other", source_ip=source_ip)

        def login():
            status, _, headers = self.request(
                "POST",
                "/auth/login",
                source_ip=source_ip,
                data={
                    "email": "session_cap_owner@example.com",
                    "password": "synthetic-regression-password",
                },
            )
            self.assertEqual(status, 200)
            return headers["Set-Cookie"].split(";", 1)[0]

        def current_user_status(cookie):
            return self.request("GET", "/users/me", cookie=cookie)[0]

        retained = [login() for _ in range(4)]
        self.assertEqual(len({first, *retained}), 5)
        for cookie in (first, *retained, other):
            self.assertEqual(current_user_status(cookie), 200)

        newest = login()
        self.assertNotIn(newest, [first, *retained])
        self.assertEqual(current_user_status(first), 401)
        for cookie in (*retained, newest, other):
            self.assertEqual(current_user_status(cookie), 200)

    def test_login_rejects_old_password_verified_before_password_change(self):
        from app.modules.auth import contracts as schemas
        from app.modules.auth import sessions as security
        from asyncio import run
        from app.modules.auth.router import login_for_access_token
        from app.shared.db.async_session import AsyncSessionLocal, async_engine
        from fastapi import Request, Response

        source_ip = "127.0.0.18"
        handle = "password_race_owner"
        cookie = self.register(handle, source_ip=source_ip)
        old_password = "synthetic-regression-password"
        new_password = "synthetic-race-new-password"
        email = f"{handle}@example.com"
        verify_password = security.verify_password

        def verify_then_change(password, password_hash):
            matched = verify_password(password, password_hash)
            self.assertTrue(matched, "The old password must verify before the change")
            status, _, _ = self.request(
                "POST",
                "/auth/change-password",
                cookie=cookie,
                source_ip=source_ip,
                data={
                    "current_password": old_password,
                    "new_password": new_password,
                },
            )
            self.assertEqual(status, 200)
            return matched

        response = Response()
        request = Request({"type": "http", "client": (source_ip, 0)})
        credentials = schemas.UserLogin(email=email, password=old_password)
        async def attempt_login():
            try:
                async with AsyncSessionLocal() as session:
                    await login_for_access_token(response, credentials, session, request)
            finally:
                await async_engine.dispose()

        with patch.object(
            security, "verify_password", side_effect=verify_then_change
        ) as verified:
            with self.assertRaises(HTTPException) as rejected:
                run(attempt_login())
            verified.assert_called_once()
        self.assertEqual(rejected.exception.status_code, 401)
        self.assertNotIn("Set-Cookie", response.headers)
        self.assertEqual(self.request("GET", "/users/me", cookie=cookie)[0], 401)
        self.assertEqual(
            self.request(
                "POST",
                "/auth/login",
                source_ip=source_ip,
                data={
                    "email": email,
                    "password": new_password,
                },
            )[0],
            200,
        )

    def test_verification_smtp_is_opt_in_and_uses_verified_tls(self):
        import smtplib
        import ssl

        from app.config import Settings
        from app.shared.mail.smtp import (
            VerificationDeliveryError,
            build_verification_sender,
        )

        sender_address = "verification@example.com"
        recipient = "skater@example.com"
        smtp_username = "synthetic-smtp-user"
        smtp_password = "synthetic-smtp-password"
        token = "A" * 43
        config = Settings(
            _env_file=None,
            database_url="sqlite:///:memory:",
            secret_key="synthetic-smtp-test-signing-key-0000",
            verification_smtp_host="smtp.example.com",
            verification_smtp_port=1465,
            verification_smtp_from=sender_address,
            verification_smtp_username=smtp_username,
            verification_smtp_password=smtp_password,
        )

        with patch("app.shared.mail.smtp.smtplib.SMTP_SSL") as connect:
            incomplete = config.model_copy(update={"verification_smtp_password": None})
            self.assertIsNone(build_verification_sender(incomplete))
            connect.assert_not_called()

            send = build_verification_sender(config)
            self.assertIsNotNone(send)
            connect.assert_not_called()
            send(recipient, token)
            connect.assert_called_once()
            self.assertEqual(connect.call_args.args, ("smtp.example.com", 1465))
            self.assertEqual(connect.call_args.kwargs["timeout"], 5)
            context = connect.call_args.kwargs["context"]
            self.assertTrue(context.check_hostname)
            self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)

            smtp = connect.return_value.__enter__.return_value
            smtp.login.assert_called_once_with(smtp_username, smtp_password)
            smtp.send_message.assert_called_once()
            (message,) = smtp.send_message.call_args.args
            self.assertEqual(
                smtp.send_message.call_args.kwargs,
                {
                    "from_addr": sender_address,
                    "to_addrs": [recipient],
                },
            )
            self.assertEqual(message["From"], sender_address)
            self.assertEqual(message["To"], recipient)
            self.assertIn(f"\n{token}\n", message.get_content())
            self.assertNotIn("://", message.get_content())
            self.assertNotIn(smtp_password, message.as_string())

            smtp.send_message.side_effect = smtplib.SMTPDataError(
                554, b"synthetic private diagnostic"
            )
            with self.assertRaises(VerificationDeliveryError) as unavailable:
                send(recipient, token)
            self.assertEqual(
                str(unavailable.exception), "Verification email is unavailable"
            )

    def test_email_verification_request_requires_delivery_and_limits_attempts(self):
        from hashlib import sha256

        from app import models
        from app.modules.auth.router import (
            VerificationDeliveryError,
            request_email_verification,
        )
        from app.shared.db.unit_of_work import Transaction as UnitOfWork
        from sqlalchemy import select

        source_ip = "127.0.0.21"
        cookie = self.register("email_request_owner", source_ip=source_ip)
        email = "email_request_owner@example.com"
        path = "/auth/email-verification/request"
        with UnitOfWork() as uow:
            from app.modules.users.repo import UserRepository

            user_id = UserRepository(uow.session).get_by_email(email).id
        challenges = models.EmailVerificationChallenge.__table__

        def stored_digest():
            with UnitOfWork() as uow:
                return uow.session.execute(
                    select(challenges.c.token_digest).where(
                        challenges.c.user_id == user_id,
                    )
                ).scalar_one_or_none()

        self.assertEqual(self.request("POST", path, source_ip=source_ip)[0], 401)
        self.assertEqual(
            self.request("POST", path, cookie=cookie, source_ip=source_ip)[0], 503
        )
        self.assertIsNone(stored_digest())

        delivered = []

        def sender(recipient, token):
            self.assertEqual(recipient, email)
            self.assertEqual(stored_digest(), sha256(token.encode("ascii")).hexdigest())
            delivered.append(token)

        def failing_sender(recipient, token):
            raise VerificationDeliveryError("synthetic delivery failure")

        def issue(send):
            from app.modules.auth import sessions as security
            from fastapi import Request

            token = cookie.split("=", 1)[1]
            identity = security.read_token(token, purpose="session")
            assert identity is not None
            request = Request(
                {
                    "type": "http",
                    "headers": [
                        (
                            security.SESSION_BINDING_HEADER.lower().encode("ascii"),
                            security.session_binding(identity.session_id).encode(
                                "ascii"
                            ),
                        )
                    ],
                }
            )
            from asyncio import run
            from app.shared.db.async_session import AsyncSessionLocal, async_engine

            async def attempt():
                try:
                    async with AsyncSessionLocal() as session:
                        return await request_email_verification(request, token, session, send)
                finally:
                    await async_engine.dispose()

            return run(attempt())

        response = issue(sender)
        self.assertEqual(response.status_code, 204)
        self.assertEqual(response.body, b"")
        self.assertNotIn("Set-Cookie", response.headers)
        self.assertEqual(issue(sender).status_code, 204)
        self.assertEqual(len(delivered), 2)
        self.assertNotEqual(delivered[0], delivered[1])
        with self.assertRaises(HTTPException) as unavailable:
            issue(failing_sender)
        self.assertEqual(unavailable.exception.status_code, 503)
        self.assertEqual(
            unavailable.exception.detail, "Verification email is unavailable"
        )
        digest_before_limit = stored_digest()
        with self.assertRaises(HTTPException) as limited:
            issue(sender)
        self.assertEqual(limited.exception.status_code, 429)
        self.assertEqual(len(delivered), 2)
        self.assertEqual(stored_digest(), digest_before_limit)

    def test_email_verification_confirm_requires_the_owning_live_session(self):
        from app import models
        from app.modules.auth.email_verification import issue_email_verification
        from app.shared.db.unit_of_work import Transaction as UnitOfWork
        from sqlalchemy import select

        source_ip = "127.0.0.20"
        owner = self.register("email_confirm_owner", source_ip=source_ip)
        other = self.register("email_confirm_other", source_ip=source_ip)
        email = "email_confirm_owner@example.com"
        other_email = "email_confirm_other@example.com"
        with UnitOfWork() as uow:
            from app.modules.users.repo import UserRepository

            owner_id = UserRepository(uow.session).get_by_email(email).id
            recipient, token = issue_email_verification(owner_id, uow)
            uow.commit()
        self.assertEqual(recipient, email)

        def confirm(cookie=None, **fields):
            return self.request(
                "POST",
                "/auth/email-verification/confirm",
                cookie=cookie,
                source_ip=source_ip,
                data={"token": token, **fields},
            )

        users = models.User.__table__

        def verification_state():
            with UnitOfWork() as uow:
                return dict(
                    uow.session.execute(
                        select(users.c.email, users.c.email_verified_at).where(
                            users.c.email.in_((email, other_email))
                        )
                    ).all()
                )

        def read_status(cookie=None):
            return self.request(
                "GET",
                "/auth/email-verification/status",
                cookie=cookie,
                source_ip=source_ip,
            )

        self.assertEqual(read_status()[0], 401)
        self.assertEqual(
            read_status(owner)[:2],
            (200, {"verified": False, "delivery_available": False}),
        )
        self.assertEqual(confirm()[0], 401)
        self.assertEqual(confirm(other, user_id=owner_id)[0], 422)
        self.assertEqual(confirm(other)[0], 400)
        self.assertEqual(
            self.request("POST", "/auth/logout", cookie=owner, source_ip=source_ip)[0],
            200,
        )
        self.assertEqual(confirm(owner)[0], 401)
        self.assertEqual(read_status(owner)[0], 401)
        self.assertEqual(verification_state(), {email: None, other_email: None})

        status, _, headers = self.request(
            "POST",
            "/auth/login",
            source_ip=source_ip,
            data={
                "email": email,
                "password": "synthetic-regression-password",
            },
        )
        self.assertEqual(status, 200)
        fresh = headers["Set-Cookie"].split(";", 1)[0]
        self.assertEqual(confirm(fresh)[0], 204)
        self.assertEqual(
            read_status(fresh)[:2],
            (200, {"verified": True, "delivery_available": False}),
        )
        self.assertEqual(
            read_status(other)[:2],
            (200, {"verified": False, "delivery_available": False}),
        )
        verified = verification_state()
        self.assertIsNotNone(verified[email])
        self.assertIsNone(verified[other_email])
        self.assertEqual(confirm(fresh)[0], 400)
        self.assertEqual(verification_state(), verified)
        self.assertEqual(self.request("GET", "/users/me", cookie=fresh)[0], 200)

    def test_email_verification_is_bound_to_account_and_address_and_single_use(self):
        from datetime import datetime, timedelta
        from hashlib import sha256

        from app import models
        from app.modules.auth.email_verification import (
            issue_email_verification,
            redeem_email_verification,
        )
        from app.shared.db.unit_of_work import Transaction as UnitOfWork
        from sqlalchemy import select

        source_ip = "127.0.0.19"
        self.register("email_verify_owner", source_ip=source_ip)
        self.register("email_verify_other", source_ip=source_ip)
        original_email = "email_verify_owner@example.com"
        changed_email = "email_verify_changed@example.com"
        users = models.User.__table__
        challenges = models.EmailVerificationChallenge.__table__
        with UnitOfWork() as uow:
            from app.modules.users.repo import UserRepository

            repository = UserRepository(uow.session)
            owner_id = repository.get_by_email(original_email).id
            other_id = repository.get_by_email("email_verify_other@example.com").id

        def issue(user_id):
            with UnitOfWork() as uow:
                result = issue_email_verification(user_id, uow)
                uow.commit()
                return result

        def redeem(user_id, token):
            with UnitOfWork() as uow:
                result = redeem_email_verification(user_id, token, uow)
                if result:
                    uow.commit()
                return result

        def assert_state(user_id, *, verified, digest):
            with UnitOfWork() as uow:
                timestamp = uow.session.execute(
                    select(users.c.email_verified_at).where(
                        users.c.id == user_id,
                    )
                ).scalar_one()
                row = uow.session.execute(
                    select(challenges.c.token_digest).where(
                        challenges.c.user_id == user_id,
                    )
                ).one_or_none()
            self.assertEqual(timestamp is not None, verified)
            self.assertEqual(row, None if digest is None else (digest,))

        def token_digest(token):
            return sha256(token.encode("ascii")).hexdigest()

        recipient, first = issue(owner_id)
        self.assertEqual(recipient, original_email)
        assert_state(owner_id, verified=False, digest=token_digest(first))
        _, replacement = issue(owner_id)
        self.assertNotEqual(first, replacement)
        _, other_token = issue(other_id)
        self.assertFalse(redeem(owner_id, first))
        self.assertFalse(redeem(other_id, replacement))
        assert_state(other_id, verified=False, digest=token_digest(other_token))
        assert_state(owner_id, verified=False, digest=token_digest(replacement))

        with UnitOfWork() as uow:
            uow.session.execute(
                challenges.update()
                .where(challenges.c.user_id == owner_id)
                .values(
                    expires_at=datetime.now(UTC) - timedelta(seconds=1),
                )
            )
            uow.commit()
        self.assertFalse(redeem(owner_id, replacement))
        assert_state(owner_id, verified=False, digest=token_digest(replacement))

        _, old_address_token = issue(owner_id)
        with UnitOfWork() as uow:
            uow.session.execute(
                users.update().where(users.c.id == owner_id).values(email=changed_email)
            )
            uow.commit()
        self.assertFalse(redeem(owner_id, old_address_token))
        assert_state(owner_id, verified=False, digest=token_digest(old_address_token))

        recipient, current = issue(owner_id)
        self.assertEqual(recipient, changed_email)
        self.assertTrue(redeem(owner_id, current))
        assert_state(owner_id, verified=True, digest=None)
        self.assertFalse(redeem(owner_id, current))
        self.assertIsNone(issue(owner_id))
        assert_state(other_id, verified=False, digest=token_digest(other_token))

    def test_password_change_requires_current_password_and_revokes_all_sessions(self):
        source_ip = "127.0.0.17"
        first = self.register("password_change_owner", source_ip=source_ip)
        other = self.register("password_change_other", source_ip=source_ip)
        old_password = "synthetic-regression-password"
        new_password = "synthetic-changed-password"
        path = "/auth/change-password"

        def login(password):
            return self.request(
                "POST",
                "/auth/login",
                source_ip=source_ip,
                data={
                    "email": "password_change_owner@example.com",
                    "password": password,
                },
            )

        def change(cookie=None, **fields):
            return self.request(
                "POST",
                path,
                cookie=cookie,
                source_ip=source_ip,
                data={
                    "current_password": old_password,
                    "new_password": new_password,
                    **fields,
                },
            )

        status, _, headers = login(old_password)
        self.assertEqual(status, 200)
        second = headers["Set-Cookie"].split(";", 1)[0]
        self.assertNotEqual(first, second)
        self.assertEqual(change()[0], 401)
        self.assertEqual(change(first, user_id=999)[0], 422)
        self.assertEqual(
            change(first, current_password="synthetic-wrong-password")[0], 400
        )
        for cookie in (first, second, other):
            self.assertEqual(self.request("GET", "/users/me", cookie=cookie)[0], 200)

        status, _, headers = change(first)
        self.assertEqual(status, 200)
        self.assertIn("Max-Age=0", headers["Set-Cookie"])
        for cookie in (first, second):
            self.assertEqual(self.request("GET", "/users/me", cookie=cookie)[0], 401)
        self.assertEqual(self.request("GET", "/users/me", cookie=other)[0], 200)
        self.assertEqual(
            change(second, current_password=new_password, new_password=old_password)[0],
            401,
        )
        status, _, headers = login(old_password)
        self.assertEqual(status, 401)
        self.assertNotIn("Set-Cookie", headers)
        status, _, headers = login(new_password)
        self.assertEqual(status, 200)
        fresh = headers["Set-Cookie"].split(";", 1)[0]
        self.assertEqual(self.request("GET", "/users/me", cookie=fresh)[0], 200)

    def test_public_park_search_normalizes_names_and_excludes_pending(self):
        from urllib.parse import urlencode
        from app.models import Skatepark, SkateparkStatus
        from app.shared.db.session import SessionLocal

        source_ip = '127.0.0.97'
        with SessionLocal.begin() as session:
            entries = [
                Skatepark(name='École Zyxpark', latitude=10, longitude=10, status=SkateparkStatus.verified),
                Skatepark(name='École Zyxpark Est', latitude=11, longitude=11, status=SkateparkStatus.verified),
                Skatepark(name='Sud ÉCOLE Zyxpark', latitude=12, longitude=12, status=SkateparkStatus.verified),
                Skatepark(name='École Zyxpark Privé', latitude=13, longitude=13, status=SkateparkStatus.pending),
                Skatepark(name='Zyxpark 100%_!', latitude=14, longitude=14, status=SkateparkStatus.verified),
            ]
            session.add_all(entries)
            session.flush()
            ids = [entry.id for entry in entries]

        def search(query, limit=20):
            return self.request('GET', '/skateparks/search?' + urlencode({'q': query, 'limit': limit}), source_ip=source_ip)

        status, rows, headers = search('eCoLe zyxpark')
        self.assertEqual(status, 200, rows)
        self.assertEqual([row['id'] for row in rows], ids[:3])
        self.assertEqual(headers.get('Cache-Control'), 'no-store')
        self.assertNotIn('Set-Cookie', headers)
        for row in rows:
            self.assertEqual(set(row), {'id', 'name', 'latitude', 'longitude', 'status', 'country_code', 'data_es_id', 'official_attributes', 'listing_state'})
            self.assertEqual(row['status'], 'verified')
            self.assertEqual(row['listing_state'], 'active')
        self.assertEqual([row['id'] for row in search('E\u0301cole Zyxpark', 2)[1]], ids[:2])
        self.assertEqual([row['id'] for row in search('100%_!')[1]], [ids[4]])
        self.assertEqual(search('%%')[1], [])
        self.assertEqual(search('nonexistent-zyxpark')[1], [])
        for query in ('', 'x', '  ', 'a' * 201, 'x\x00y'):
            self.assertEqual(search(query)[0], 422, repr(query))
        for limit in (0, 21, -1):
            self.assertEqual(search('zyxpark', limit)[0], 422)
        self.assertEqual(self.request('GET', '/skateparks/search?q=abc&q=def', source_ip=source_ip)[0], 400)
        self.assertEqual(self.request('GET', '/skateparks/search?q=abc&limit=1&limit=2', source_ip=source_ip)[0], 400)
        self.assertEqual(self.request('GET', f'/skateparks/{ids[0]}', source_ip=source_ip)[0], 200)
        with SessionLocal.begin() as session:
            for park_id in ids:
                session.delete(session.get(Skatepark, park_id))

    def test_public_park_search_rate_limit_isolated_by_ip(self):
        endpoint = '/skateparks/search?q=synthetic-rate-limit-test'
        for _ in range(60):
            status, payload, _ = self.request('GET', endpoint, source_ip='127.0.0.98')
            self.assertEqual(status, 200, payload)
        status, _, headers = self.request('GET', endpoint, source_ip='127.0.0.98')
        self.assertEqual(status, 429)
        self.assertGreater(int(headers['Retry-After']), 0)
        self.assertEqual(headers.get('Cache-Control'), 'no-store')
        self.assertEqual(self.request('GET', endpoint, source_ip='127.0.0.99')[0], 200)

    def test_public_single_park_lookup_excludes_pending_and_private_fields(self):
        from app.models import Skatepark, SkateparkStatus, User
        from app.shared.db.session import SessionLocal

        source_ip = '127.0.0.96'
        cookie = self.register('regression_park_link', source_ip=source_ip)
        owner_id = self.request('GET', '/users/me', cookie=cookie)[1]['id']
        with SessionLocal.begin() as session:
            identity = session.get(User, owner_id).stable_id
            verified = Skatepark(name='Synthetic shared park', latitude=-33.9876, longitude=151.2345, status=SkateparkStatus.verified, created_by_user_id=owner_id, created_by_user_uuid=identity)
            pending = Skatepark(name='Synthetic private pending park', latitude=-34.9876, longitude=152.2345, status=SkateparkStatus.pending, created_by_user_id=owner_id, created_by_user_uuid=identity)
            session.add_all([verified, pending])
            session.flush()
            verified_id, pending_id = verified.id, pending.id
        path = f'/skateparks/{verified_id}'
        status, public_park, headers = self.request('GET', path, source_ip=source_ip)
        self.assertEqual(status, 200, public_park)
        self.assertEqual(headers.get('Cache-Control'), 'public, max-age=60')
        self.assertNotIn('Set-Cookie', headers)
        self.assertEqual(public_park['id'], verified_id)
        self.assertEqual(public_park['status'], 'verified')
        self.assertEqual(set(public_park), {'id', 'name', 'latitude', 'longitude', 'status', 'country_code', 'data_es_id', 'official_attributes', 'listing_state'})
        self.assertEqual(public_park['listing_state'], 'active')
        status, authenticated, headers = self.request('GET', path, cookie=cookie, source_ip=source_ip)
        self.assertEqual(status, 200)
        self.assertEqual(authenticated, public_park)
        self.assertNotIn('Set-Cookie', headers)
        for path in (f'/skateparks/{pending_id}', '/skateparks/2147483647', '/skateparks/9999999999'):
            for credential in (None, cookie):
                status, payload, headers = self.request('GET', path, cookie=credential, source_ip=source_ip)
                self.assertEqual(status, 404, payload)
                self.assertEqual(payload, {'detail': 'Skatepark not found'})
                self.assertEqual(headers.get('Cache-Control'), 'no-store')
        for invalid in ('0', '-1', '01', '1.0', '1e2', '99999999999'):
            self.assertEqual(self.request('GET', f'/skateparks/{invalid}', source_ip=source_ip)[0], 422)
        self.assertEqual(self.request('GET', '/skateparks/countries', source_ip=source_ip)[0], 200)
        self.assertEqual(self.request('GET', '/users/me', cookie=cookie)[2].get('Cache-Control'), 'no-store')

    def test_personal_export_requires_recent_auth_and_excludes_peer_private_data(self):
        from uuid import uuid4
        from datetime import datetime, timedelta

        from app.models import AuthSession, FreeRide, Friendship, FriendshipStatus, MeetupSpot, Profile, User, UserBlock
        from app.shared.db.session import SessionLocal
        from sqlalchemy import update

        source_ip = "127.0.0.93"
        owner = self.register(f"export_{uuid4().hex[:12]}", source_ip=source_ip)
        peer = self.register(f"peer_{uuid4().hex[:12]}", source_ip=source_ip)
        owner_id = self.request("GET", "/users/me", cookie=owner)[1]["id"]
        peer_id = self.request("GET", "/users/me", cookie=peer)[1]["id"]
        endpoint = "/users/me/export"
        now = datetime.now(UTC)
        with SessionLocal.begin() as session:
            owner_user, peer_user = session.get(User, owner_id), session.get(User, peer_id)
            owner_uuid, peer_uuid = owner_user.stable_id, peer_user.stable_id
            peer_email = peer_user.email
            peer_handle = f"peer_{uuid4().hex[:12]}"
            peer_user.profile.username = peer_handle
            session.execute(update(AuthSession).where(AuthSession.user_id == owner_id).values(auth_time=None))
            session.add_all([
                FreeRide(user_id=owner_id, user_uuid=owner_uuid, title="Owner export ride", start_time=now, end_time=now + timedelta(seconds=10), duration_seconds=10, distance_meters=10, average_speed_kmh=3.6, path_data=[[1, 2, 1000], [1, 2.0001, 11000]]),
                FreeRide(user_id=peer_id, user_uuid=peer_uuid, title="PRIVATE_PEER_RIDE", start_time=now, end_time=now + timedelta(seconds=10), duration_seconds=10, distance_meters=10, average_speed_kmh=3.6, path_data=[[3, 4, 1000], [3, 4.0001, 11000]]),
                Friendship(requester_id=owner_id, requester_uuid=owner_uuid, addressee_id=peer_id, addressee_uuid=peer_uuid, status=FriendshipStatus.accepted),
                MeetupSpot(owner_id=peer_id, owner_uuid=peer_uuid, friend_id=owner_id, friend_uuid=owner_uuid, latitude=77.1234, longitude=88.1234, expires_at=now + timedelta(hours=1)),
            ])
        self.assertEqual(self.request("POST", endpoint)[0], 401)
        self.assertEqual(self.request("POST", endpoint, cookie=owner)[0], 403)
        status, payload, _ = self.request("POST", "/auth/reauthenticate", cookie=owner, data={"password": "synthetic-regression-password"}, source_ip=source_ip)
        self.assertIn(status, (200, 204), payload)
        status, document, headers = self.request("POST", endpoint, cookie=owner, source_ip=source_ip)
        self.assertEqual(status, 200, document)
        self.assertIn("no-store", headers["Cache-Control"])
        self.assertEqual(document["schema_version"], 1)
        self.assertEqual(document["account"]["stable_id"], str(owner_uuid))
        self.assertEqual([ride["title"] for ride in document["rides"]], ["Owner export ride"])
        self.assertEqual(document["friendships"][0]["peer_username"], peer_handle)
        self.assertEqual(document["meetup_pins"], [])
        serialized = str(document)
        for forbidden in (peer_email, str(peer_uuid), "PRIVATE_PEER_RIDE", "77.1234", "hashed_password", "refresh_token_hash", "invite_digest", "token_digest"):
            self.assertNotIn(forbidden, serialized)
        for _ in range(2):
            self.assertEqual(self.request("POST", endpoint, cookie=owner, source_ip=source_ip)[0], 200)
        status, _, headers = self.request("POST", endpoint, cookie=owner, source_ip=source_ip)
        self.assertEqual(status, 429)
        self.assertGreater(int(headers["Retry-After"]), 0)

    def test_personal_export_rejects_oversized_data_without_partial_download(self):
        from uuid import uuid4
        from datetime import datetime, timedelta

        from app.models import FreeRide, User
        from app.shared.db.session import SessionLocal
        from app.shared.privacy_export import MAX_EXPORT_BYTES

        source_ip = "127.0.0.94"
        owner = self.register(f"export_{uuid4().hex[:12]}", source_ip=source_ip)
        owner_id = self.request("GET", "/users/me", cookie=owner)[1]["id"]
        now = datetime.now(UTC)
        with SessionLocal.begin() as session:
            identity = session.get(User, owner_id).stable_id
            # Seed a deliberately oversized historical record directly; no production
            # ride input limit is relaxed by this regression test.
            session.add(FreeRide(user_id=owner_id, user_uuid=identity, title="x" * MAX_EXPORT_BYTES, start_time=now, end_time=now + timedelta(seconds=10), duration_seconds=10, distance_meters=10, average_speed_kmh=3.6, path_data=[]))
        status, payload, _ = self.request("POST", "/auth/reauthenticate", cookie=owner, data={"password": "synthetic-regression-password"}, source_ip=source_ip)
        self.assertIn(status, (200, 204), payload)
        status, payload, headers = self.request("POST", "/users/me/export", cookie=owner, source_ip=source_ip)
        self.assertEqual(status, 413)
        self.assertEqual(payload, {"detail": "personal_export_too_large"})
        self.assertIn("no-store", headers["Cache-Control"])
        self.assertIsNone(headers.get("Content-Disposition"))
        self.assertEqual(self.request("GET", "/users/me", cookie=owner)[0], 200)
        with SessionLocal.begin() as session:
            from sqlalchemy import delete
            session.execute(delete(FreeRide).where(FreeRide.user_uuid == identity))
        status, payload, _ = self.request("POST", "/users/me/export", cookie=owner, source_ip=source_ip)
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["rides"], [])

    def test_account_deletion_requires_confirmation_and_revokes_all_sessions(self):
        from uuid import uuid4

        from app.models import AuthSession, User
        from app.shared.db.session import SessionLocal
        from sqlalchemy import select, update

        handle = f"erase_{uuid4().hex[:12]}"
        source_ip = "127.0.0.91"
        first = self.register(handle, source_ip=source_ip)
        other = self.register(f"peer_{uuid4().hex[:12]}", source_ip=source_ip)
        credentials = {"email": f"{handle}@example.com", "password": "synthetic-regression-password"}
        status, payload, headers = self.request("POST", "/auth/login", data=credentials, source_ip=source_ip)
        self.assertEqual(status, 200, payload)
        second = headers["Set-Cookie"].split(";", 1)[0]
        refresh = next(cookie.split(";", 1)[0] for cookie in headers.get_all("Set-Cookie", []) if cookie.split("=", 1)[0].endswith("_refresh"))
        endpoint = "/users/me/delete"
        self.assertEqual(self.request("POST", endpoint, data={"confirm": True})[0], 401)
        for invalid in ({}, {"confirm": False}, {"confirm": 1}, {"confirm": "true"}, {"confirm": True, "user_id": 1}):
            self.assertEqual(self.request("POST", endpoint, cookie=first, data=invalid, source_ip=source_ip)[0], 422, invalid)
        self.assertEqual(self.request("GET", "/users/me", cookie=first)[0], 200)
        with SessionLocal.begin() as session:
            owner_id = session.scalar(select(User.id).where(User.email == credentials["email"]))
            session.execute(update(AuthSession).where(AuthSession.user_id == owner_id).values(auth_time=None))
        status, payload, _ = self.request("POST", endpoint, cookie=first, data={"confirm": True}, source_ip=source_ip)
        self.assertEqual(status, 403, payload)
        self.assertEqual(payload["detail"], "recent_auth_required")
        self.assertEqual(self.request("GET", "/users/me", cookie=first)[0], 200)
        status, payload, _ = self.request("POST", "/auth/reauthenticate", cookie=first, data={"password": credentials["password"]}, source_ip=source_ip)
        self.assertIn(status, (200, 204), payload)
        status, payload, headers = self.request("POST", endpoint, cookie=first, data={"confirm": True}, source_ip=source_ip)
        self.assertEqual(status, 200, payload)
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        self.assertIn("Max-Age=0", headers["Set-Cookie"])
        for cookie in (first, second):
            self.assertEqual(self.request("GET", "/users/me", cookie=cookie)[0], 401)
        self.assertEqual(self.request("POST", "/auth/refresh", cookie=refresh)[0], 401)
        self.assertEqual(self.request("POST", "/auth/login", data=credentials, source_ip=source_ip)[0], 401)
        self.assertEqual(self.request("GET", "/users/me", cookie=other)[0], 200)
        self.assertEqual(self.request("POST", endpoint, cookie=first, data={"confirm": True})[0], 401)

    def test_account_deletion_erases_private_park_activity_and_preserves_verified_parks(self):
        from uuid import uuid4

        from app.models import CheckIn, FavoritePark, LogbookVisit, Profile, Skatepark, SkateparkStatus, User
        from app.modules.skateparks.models import ParkConditionReport, ParkCorrectionReport
        from app.modules.skateparks.public import purge_expired_conditions
        from app.shared.db.session import SessionLocal
        from sqlalchemy import select, func, update
        from datetime import datetime, timedelta

        source_ip = "127.0.0.92"
        owner = self.register(f"erase_{uuid4().hex[:12]}", source_ip=source_ip)
        peer = self.register(f"peer_{uuid4().hex[:12]}", source_ip=source_ip)
        owner_id = self.request("GET", "/users/me", cookie=owner)[1]["id"]
        peer_id = self.request("GET", "/users/me", cookie=peer)[1]["id"]
        with SessionLocal.begin() as session:
            owner_uuid = session.get(User, owner_id).stable_id
            peer_uuid = session.get(User, peer_id).stable_id
            verified = Skatepark(name="Synthetic retained park", latitude=-45.1234, longitude=-123.4567, status=SkateparkStatus.verified, created_by_user_id=owner_id, created_by_user_uuid=owner_uuid)
            pending = Skatepark(name="Synthetic pending park", latitude=-46.1234, longitude=-124.4567, status=SkateparkStatus.pending, created_by_user_id=owner_id, created_by_user_uuid=owner_uuid)
            session.add_all([verified, pending])
            session.flush()
            verified_id, pending_id = verified.id, pending.id
            session.add_all([FavoritePark(user_id=owner_id, user_uuid=owner_uuid, park_id=verified_id), FavoritePark(user_id=peer_id, user_uuid=peer_uuid, park_id=verified_id)])
            now = datetime.now(UTC)
            session.add(ParkConditionReport(user_id=owner_id, user_uuid=owner_uuid, park_id=verified_id, category="surface", observation="dry", observed_at=now, expires_at=now + timedelta(hours=1)))
        correction_path = f'/skateparks/{verified_id}/corrections'
        self.assertEqual(self.request('POST', correction_path, cookie=owner, data={'category': 'wrong_name', 'note': 'Synthetic owner correction', 'suggested_name': 'Corrected retained park'})[0], 204)
        self.assertEqual(self.request('POST', correction_path, cookie=peer, data={'category': 'wrong_location', 'note': 'PRIVATE_PEER_CORRECTION', 'suggested_latitude': -45.1235, 'suggested_longitude': -123.4567})[0], 204)
        self.assertEqual(self.request('POST', f'/skateparks/{pending_id}/corrections', cookie=owner, data={'category': 'wrong_name'})[0], 404)
        status, payload, _ = self.request("POST", f"/skateparks/{verified_id}/checkin", cookie=owner, data={"latitude": -45.1234, "longitude": -123.4567, "accuracy": 10}, source_ip=source_ip)
        self.assertEqual(status, 200, payload)
        status, payload, _ = self.request("POST", "/auth/reauthenticate", cookie=owner, data={"password": "synthetic-regression-password"}, source_ip=source_ip)
        self.assertIn(status, (200, 204), payload)
        status, exported, _ = self.request('POST', '/users/me/export', cookie=owner, source_ip=source_ip)
        self.assertEqual(status, 200, exported)
        self.assertEqual(len(exported['park_correction_reports']), 1)
        correction = exported['park_correction_reports'][0]
        self.assertEqual(correction['park_id'], verified_id)
        self.assertEqual(correction['note'], 'Synthetic owner correction')
        self.assertEqual(correction['suggested_name'], 'Corrected retained park')
        self.assertNotIn('PRIVATE_PEER_CORRECTION', str(exported))
        status, payload, _ = self.request("POST", "/users/me/delete", cookie=owner, data={"confirm": True}, source_ip=source_ip)
        self.assertEqual(status, 200, payload)
        with SessionLocal() as session:
            self.assertIsNone(session.get(User, owner_id))
            self.assertIsNone(session.get(Skatepark, pending_id))
            retained = session.get(Skatepark, verified_id)
            self.assertEqual(retained.status, SkateparkStatus.verified)
            self.assertIsNone(retained.created_by_user_id)
            self.assertIsNone(retained.created_by_user_uuid)
            for model in (Profile, CheckIn, FavoritePark, LogbookVisit, ParkConditionReport, ParkCorrectionReport):
                self.assertEqual(session.scalar(select(func.count()).select_from(model).where(model.user_id == owner_id)), 0, model.__name__)
            self.assertIsNotNone(session.get(User, peer_id))
            self.assertIsNotNone(session.get(FavoritePark, (peer_id, verified_id)))
            peer_report = session.scalar(select(ParkCorrectionReport).where(ParkCorrectionReport.user_id == peer_id))
            self.assertIsNotNone(peer_report)
            self.assertEqual(peer_report.user_uuid, peer_uuid)
            self.assertEqual(peer_report.note, 'PRIVATE_PEER_CORRECTION')
        # Maintenance retains current reports and removes expired ones.
        with SessionLocal.begin() as session:
            cutoff = datetime.now(UTC)
            purge_expired_conditions(session, cutoff)
            self.assertEqual(session.scalar(select(func.count()).select_from(ParkCorrectionReport).where(ParkCorrectionReport.user_id == peer_id)), 1)
            session.execute(update(ParkCorrectionReport).where(ParkCorrectionReport.user_id == peer_id).values(created_at=cutoff - timedelta(days=91), expires_at=cutoff - timedelta(days=1)))
            purge_expired_conditions(session, cutoff)
            self.assertEqual(session.scalar(select(func.count()).select_from(ParkCorrectionReport).where(ParkCorrectionReport.user_id == peer_id)), 0)
        self.assertEqual(self.request('POST', correction_path, cookie=peer, data={'category': 'wrong_location'})[0], 204)

    def test_logout_all_revokes_only_the_callers_sessions(self):
        first = self.register("regression_all_sessions", source_ip="127.0.0.6")
        other = self.register("regression_other_session", source_ip="127.0.0.6")

        def login():
            status, _, headers = self.request(
                "POST",
                "/auth/login",
                source_ip="127.0.0.6",
                data={
                    "email": "regression_all_sessions@example.com",
                    "password": "synthetic-regression-password",
                },
            )
            self.assertEqual(status, 200)
            return headers["Set-Cookie"].split(";", 1)[0]

        second = login()
        self.assertNotEqual(first, second)
        for cookie in (first, second, other):
            self.assertEqual(self.request("GET", "/users/me", cookie=cookie)[0], 200)
        self.assertEqual(self.request("POST", "/auth/logout-all")[0], 401)
        status, _, headers = self.request("POST", "/auth/logout-all", cookie=first)
        self.assertEqual(status, 200)
        self.assertIn("Max-Age=0", headers["Set-Cookie"])
        for cookie in (first, second):
            self.assertEqual(self.request("GET", "/users/me", cookie=cookie)[0], 401)
        self.assertEqual(self.request("GET", "/users/me", cookie=other)[0], 200)
        fresh = login()
        self.assertEqual(
            self.request("POST", "/auth/logout-all", cookie=second)[0], 401
        )
        self.assertEqual(self.request("GET", "/users/me", cookie=fresh)[0], 200)

    def test_logout_revokes_session_on_server(self):
        cookie = self.register("regression_session")
        self.assertEqual(self.request("GET", "/users/me", cookie=cookie)[0], 200)
        self.assertEqual(self.request("POST", "/auth/logout", cookie=cookie)[0], 200)
        self.assertEqual(self.request("GET", "/users/me", cookie=cookie)[0], 401)

    def test_friend_request_budget_is_per_sender_and_precedes_lookup(self):
        source_ip = "127.0.0.10"
        sender = self.register("budget_sender", source_ip=source_ip)
        other_sender = self.register("budget_other_sender", source_ip=source_ip)
        first_recipient = self.register("budget_first_recipient", source_ip=source_ip)
        recipient = self.register("budget_recipient", source_ip=source_ip)

        def send(cookie, username):
            return self.request(
                "POST",
                "/friends/request",
                cookie=cookie,
                source_ip=source_ip,
                data={"username": username},
            )

        for attempt in range(9):
            self.assertEqual(send(sender, f"budget_missing_{attempt}")[0], 404)
        self.assertEqual(send(sender, "budget_first_recipient")[0], 202)
        status, friends, _ = self.request("GET", "/friends/", cookie=first_recipient)
        self.assertEqual(status, 200)
        self.assertEqual(len(friends["pending_incoming"]), 1)

        for username in ("budget_recipient", "budget_missing_extra"):
            with self.subTest(username=username):
                status, _, headers = send(sender, username)
                self.assertEqual(status, 429)
                self.assertGreater(int(headers["Retry-After"]), 0)
        status, friends, _ = self.request("GET", "/friends/", cookie=recipient)
        self.assertEqual(status, 200)
        self.assertEqual(friends["pending_incoming"], [])
        self.assertEqual(send(other_sender, "budget_recipient")[0], 202)

    def test_meetup_same_coordinates_renews_one_hour_expiration(self):
        import sqlite3
        from contextlib import closing
        from datetime import UTC, datetime, timedelta
        from pathlib import Path

        source_ip = "127.0.0.15"
        owner = self.register("meetup_renew_owner", source_ip=source_ip)
        owner = self.sign_in_for_protected_action(
            "meetup_renew_owner", source_ip=source_ip
        )
        friend = self.register("meetup_renew_friend", source_ip=source_ip)

        status, _, _ = self.request(
            "POST",
            "/friends/request",
            cookie=owner,
            data={"username": "meetup_renew_friend"},
        )
        self.assertEqual(status, 202)

        status, friends, _ = self.request("GET", "/friends/", cookie=friend)
        self.assertEqual(status, 200)
        request_id = friends["pending_incoming"][0]["id"]

        self.assertEqual(
            self.request(
                "PUT",
                f"/friends/accept/{request_id}",
                cookie=friend,
            )[0],
            200,
        )

        status, owner_data, _ = self.request("GET", "/users/me", cookie=owner)
        self.assertEqual(status, 200)
        owner_id = owner_data["id"]

        status, friend_data, _ = self.request("GET", "/users/me", cookie=friend)
        self.assertEqual(status, 200)
        friend_id = friend_data["id"]

        position = {"latitude": 48.5, "longitude": 2.5}
        meetup_path = f"/meetups/{friend_id}"

        status, _, _ = self.create_share(
            "PUT", meetup_path, cookie=owner, data=position
        )
        self.assertEqual(status, 204)

        database = Path.cwd() / "security-tests.db"

        with closing(
            sqlite3.connect(f"{database.as_uri()}?mode=rw", uri=True)
        ) as connection:
            short_expiry = datetime.now(UTC) + timedelta(minutes=1)

            with connection:
                result = connection.execute(
                    """
                    UPDATE meetup_spots
                    SET expires_at = ?
                    WHERE owner_id = ? AND friend_id = ?
                    """,
                    (
                        short_expiry.replace(tzinfo=None).isoformat(sep=" "),
                        owner_id,
                        friend_id,
                    ),
                )

            self.assertEqual(result.rowcount, 1)

            status, _, _ = self.create_share(
                "PUT", meetup_path, cookie=owner, data=position
            )
            self.assertEqual(status, 204)

            row = connection.execute(
                """
                SELECT expires_at FROM meetup_spots
                WHERE owner_id = ? AND friend_id = ?
                """,
                (owner_id, friend_id),
            ).fetchone()

        self.assertIsNotNone(row)

        refreshed_expiry = datetime.fromisoformat(row[0])
        if refreshed_expiry.tzinfo is None:
            refreshed_expiry = refreshed_expiry.replace(tzinfo=UTC)

        self.assertGreater(refreshed_expiry, short_expiry)
        self.assertGreaterEqual(
            refreshed_expiry,
            datetime.now(UTC) + timedelta(minutes=59),
        )

    def test_startup_purges_expired_location_records_but_keeps_active_ones(self):
        import asyncio
        import os
        import sqlite3
        from contextlib import closing
        from pathlib import Path

        from app.main import app

        scratch = Path.cwd()
        database = scratch / "security-tests.db"
        self.assertTrue(scratch.name.startswith("skaters-security-tests-"))
        self.assertEqual(os.environ.get("DATABASE_URL"), f"sqlite:///{database}")

        source_ip = "127.0.0.14"
        owner = self.register("retention_owner", source_ip=source_ip)
        owner = self.sign_in_for_protected_action(
            "retention_owner", source_ip=source_ip
        )

        def get(path, cookie):
            status, data, _ = self.request("GET", path, cookie=cookie)
            self.assertEqual(status, 200, path)
            return data

        owner_id = get("/users/me", owner)["id"]

        def grant_and_pin(username):
            viewer = self.register(username, source_ip=source_ip)
            self.assertEqual(
                self.request(
                    "POST",
                    "/friends/request",
                    cookie=owner,
                    data={"username": username},
                )[0],
                202,
            )
            request_id = get("/friends/", viewer)["pending_incoming"][0]["id"]
            self.assertEqual(
                self.request("PUT", f"/friends/accept/{request_id}", cookie=viewer)[0],
                200,
            )
            viewer_id = get("/users/me", viewer)["id"]
            self.assertEqual(
                self.create_share("POST", f"/location/share/{viewer_id}", cookie=owner)[
                    0
                ],
                200,
            )
            self.assertEqual(
                self.create_share(
                    "PUT",
                    f"/meetups/{viewer_id}",
                    cookie=owner,
                    data={"latitude": 48.5, "longitude": 2.5},
                )[0],
                204,
            )
            return viewer_id

        expired_id = grant_and_pin("retention_expired")
        active_id = grant_and_pin("retention_active")
        with closing(
            sqlite3.connect(f"{database.as_uri()}?mode=rw", uri=True)
        ) as connection:
            with connection:
                for statement in (
                    "UPDATE location_shares SET expires_at = ? WHERE sharer_id = ? AND viewer_id = ?",
                    "UPDATE meetup_spots SET expires_at = ? WHERE owner_id = ? AND friend_id = ?",
                ):
                    self.assertEqual(
                        connection.execute(
                            statement, ("2000-01-01 00:00:00", owner_id, expired_id)
                        ).rowcount,
                        1,
                    )

            def remaining_peers():
                return tuple(
                    {row[0] for row in connection.execute(query, (owner_id,))}
                    for query in (
                        "SELECT viewer_id FROM location_shares WHERE sharer_id = ?",
                        "SELECT friend_id FROM meetup_spots WHERE owner_id = ?",
                    )
                )

            self.assertEqual(
                remaining_peers(), ({expired_id, active_id}, {expired_id, active_id})
            )

            async def check_startup_cleanup():
                async with app.router.lifespan_context(app):
                    deadline = monotonic() + 4
                    while monotonic() < deadline:
                        if remaining_peers() == ({active_id}, {active_id}):
                            return
                        await asyncio.sleep(0.05)
                    self.assertEqual(remaining_peers(), ({active_id}, {active_id}))

            asyncio.run(check_startup_cleanup())

    def test_revoke_share_sends_removal_to_open_viewer_socket(self):
        source_ip = "127.0.0.89"
        publisher = self.register("ws_revoke_publisher", source_ip=source_ip)
        publisher = self.sign_in_for_protected_action(
            "ws_revoke_publisher", source_ip=source_ip
        )
        viewer = self.register("ws_revoke_viewer", source_ip=source_ip)

        status, _, _ = self.request(
            "POST",
            "/friends/request",
            cookie=publisher,
            data={"username": "ws_revoke_viewer"},
        )
        self.assertEqual(status, 202)
        status, friends, _ = self.request("GET", "/friends/", cookie=viewer)
        self.assertEqual(status, 200)
        request_id = friends["pending_incoming"][0]["id"]
        self.assertEqual(
            self.request("PUT", f"/friends/accept/{request_id}", cookie=viewer)[0],
            200,
        )

        def account_id(cookie):
            status, user, _ = self.request("GET", "/users/me", cookie=cookie)
            self.assertEqual(status, 200)
            return user["id"]

        publisher_id = account_id(publisher)
        viewer_id = account_id(viewer)
        self.assertEqual(
            self.create_share(
                "POST", f"/location/share/{viewer_id}", cookie=publisher
            )[0],
            200,
        )

        from app.modules.auth.sessions import read_token, session_binding

        def open_socket(cookie):
            token = cookie.partition("=")[2]
            identity = read_token(token, purpose="session")
            self.assertIsNotNone(identity)
            protocols = [
                "skaters.location.v1",
                f"skaters.session.{session_binding(identity.session_id)}",
            ]
            return connect(
                f"ws://127.0.0.1:{self.port}/location/ws",
                origin="https://security-tests.invalid",
                additional_headers={"Cookie": cookie},
                subprotocols=protocols,
                proxy=None,
                open_timeout=4,
                close_timeout=1,
            )

        with (
            open_socket(viewer) as viewer_socket,
            open_socket(publisher) as publisher_socket,
        ):
            publisher_socket.send(json.dumps({"latitude": 48.5, "longitude": 2.5}))
            update = json.loads(viewer_socket.recv(timeout=3))
            self.assertEqual(update["user_id"], publisher_id)
            self.assertEqual(update["latitude"], 48.5)
            self.assertEqual(update["longitude"], 2.5)

            status, payload, _ = self.request(
                "DELETE", f"/location/share/{viewer_id}", cookie=publisher
            )
            self.assertEqual(status, 200, payload)

            removal = json.loads(viewer_socket.recv(timeout=3))
            self.assertEqual(removal["type"], "location_removed")
            self.assertEqual(removal["user_id"], publisher_id)
            self.assertTrue(removal["timestamp"])

    def test_block_stops_live_updates_to_an_open_viewer_socket(self):
        self.check_live_viewer_revocation(containment=False)

    def test_containment_stops_live_updates_to_an_open_viewer_socket(self):
        self.check_live_viewer_revocation(containment=True)

    def check_live_viewer_revocation(self, *, containment):
        source_ip = "127.0.0.87" if containment else "127.0.0.13"
        prefix = "wsc" if containment else "ws"
        blocked_name = f"{prefix}_target" if containment else "ws_blocked_viewer"
        allowed_name = f"{prefix}_peer" if containment else "ws_allowed_viewer"
        publisher = self.register(f"{prefix}_publisher", source_ip=source_ip)
        publisher = self.sign_in_for_protected_action(
            f"{prefix}_publisher", source_ip=source_ip
        )
        blocked = self.register(blocked_name, source_ip=source_ip)
        allowed = self.register(allowed_name, source_ip=source_ip)

        def account_id(cookie):
            status, user, _ = self.request("GET", "/users/me", cookie=cookie)
            self.assertEqual(status, 200)
            return user["id"]

        for username, viewer in ((blocked_name, blocked), (allowed_name, allowed)):
            status, _, _ = self.request(
                "POST",
                "/friends/request",
                cookie=publisher,
                data={"username": username},
            )
            self.assertEqual(status, 202)
            status, friends, _ = self.request("GET", "/friends/", cookie=viewer)
            self.assertEqual(status, 200)
            request_id = friends["pending_incoming"][0]["id"]
            self.assertEqual(
                self.request("PUT", f"/friends/accept/{request_id}", cookie=viewer)[0],
                200,
            )
            self.assertEqual(
                self.create_share(
                    "POST", f"/location/share/{account_id(viewer)}", cookie=publisher
                )[0],
                200,
            )

        publisher_id = account_id(publisher)
        blocked_id = account_id(blocked)
        block_path = f"/friends/blocks/{blocked_id}"

        from app.modules.auth.sessions import read_token, session_binding

        def open_socket(cookie):
            token = cookie.partition("=")[2]
            identity = read_token(token, purpose="session")
            self.assertIsNotNone(identity)
            protocols = [
                "skaters.location.v1",
                f"skaters.session.{session_binding(identity.session_id)}",
            ]
            return connect(
                f"ws://127.0.0.1:{self.port}/location/ws",
                origin="https://security-tests.invalid",
                additional_headers={"Cookie": cookie},
                subprotocols=protocols,
                proxy=None,
                open_timeout=4,
                close_timeout=1,
            )

        def check_update(message, point):
            update = json.loads(message)
            self.assertEqual(update["user_id"], publisher_id)
            for coordinate, value in point.items():
                self.assertEqual(update[coordinate], value)

        with (
            open_socket(blocked) as blocked_socket,
            open_socket(allowed) as allowed_socket,
            open_socket(publisher) as publisher_socket,
        ):
            before = {"latitude": 48.5, "longitude": 2.5}
            publisher_socket.send(json.dumps(before))
            check_update(blocked_socket.recv(timeout=3), before)
            check_update(allowed_socket.recv(timeout=3), before)
            if containment:
                from app.contain_account import contain_account

                self.assertTrue(contain_account(blocked_id))
            else:
                self.assertEqual(
                    self.request("PUT", block_path, cookie=publisher)[0], 204
                )
                removal = json.loads(blocked_socket.recv(timeout=3))
                self.assertEqual(removal["type"], "location_removed")
                self.assertEqual(removal["user_id"], publisher_id)

            after = {"latitude": 48.6, "longitude": 2.6}
            deadline = monotonic() + 6
            while monotonic() < deadline:
                publisher_socket.send(json.dumps(after))
                try:
                    message = allowed_socket.recv(timeout=0.5)
                except TimeoutError:
                    continue
                check_update(message, after)
                break
            else:
                self.fail(
                    "The still-authorized viewer did not receive a post-revocation update"
                )

            if containment:
                from app.modules.location.router import SESSION_CHECK_SECONDS
                from websockets.exceptions import ConnectionClosedError

                with self.assertRaises(ConnectionClosedError) as closed:
                    blocked_socket.recv(timeout=SESSION_CHECK_SECONDS + 3)
                self.assertIsNotNone(closed.exception.rcvd)
                self.assertEqual(closed.exception.rcvd.code, 4001)
            else:
                with self.assertRaises(TimeoutError):
                    blocked_socket.recv(timeout=1)

    def test_block_revokes_crew_access_and_unblock_does_not_restore_it(self):
        source_ip = "127.0.0.12"
        alice = self.register("block_alice", source_ip=source_ip)
        bob = self.register("block_bob", source_ip=source_ip)
        bob = self.sign_in_for_protected_action("block_bob", source_ip=source_ip)
        alice = self.sign_in_for_protected_action("block_alice", source_ip=source_ip)

        def get(path, cookie):
            status, data, _ = self.request("GET", path, cookie=cookie)
            self.assertEqual(status, 200, path)
            return data

        def send(cookie, username):
            return self.request(
                "POST", "/friends/request", cookie=cookie, data={"username": username}
            )[0]

        def connect():
            self.assertEqual(send(alice, "block_bob"), 202)
            request_id = get("/friends/", bob)["pending_incoming"][0]["id"]
            self.assertEqual(
                self.request("PUT", f"/friends/accept/{request_id}", cookie=bob)[0], 200
            )

        alice_id = get("/users/me", alice)["id"]
        bob_id = get("/users/me", bob)["id"]
        block_path = f"/friends/blocks/{bob_id}"
        reverse_path = f"/friends/blocks/{alice_id}"
        self.assertEqual(self.request("PUT", block_path)[0], 401)
        self.assertEqual(self.request("PUT", block_path, cookie=alice)[0], 404)
        connect()
        directions = ((alice, bob_id), (bob, alice_id))
        position = {"latitude": 48.5, "longitude": 2.5}
        for owner, peer_id in directions:
            self.assertEqual(
                self.create_share("POST", f"/location/share/{peer_id}", cookie=owner)[
                    0
                ],
                200,
            )
            self.assertEqual(
                self.create_share(
                    "PUT", f"/meetups/{peer_id}", cookie=owner, data=position
                )[0],
                204,
            )
            for method, path, payload, success in (
                ("POST", f"/location/share/{peer_id}", None, 200),
                ("PUT", f"/meetups/{peer_id}", position, 204),
            ):
                status, state, _ = self.request("GET", path + "/revision", cookie=owner)
                self.assertEqual(status, 200)
                self.assertEqual(
                    self.request(method, path, cookie=owner, data=payload)[0], 428
                )
                self.assertIn(self.request("DELETE", path, cookie=owner)[0], (200, 204))
                self.assertEqual(
                    self.request(
                        method,
                        path,
                        cookie=owner,
                        data=payload,
                        share_revision=state["revision"],
                    )[0],
                    412,
                )
                self.assertEqual(
                    self.create_share(method, path, cookie=owner, data=payload)[0],
                    success,
                )
        for owner, peer_id in directions:
            self.assertEqual(len(get("/location/viewers", owner)), 1)
            self.assertEqual(len(get(f"/meetups/{peer_id}", owner)), 2)

        for _ in range(2):
            self.assertEqual(self.request("PUT", block_path, cookie=alice)[0], 204)
        self.assertEqual(
            [user["id"] for user in get("/friends/blocks", alice)], [bob_id]
        )
        self.assertEqual(get("/friends/blocks", bob), [])
        self.assertEqual(self.request("DELETE", reverse_path, cookie=bob)[0], 204)
        self.assertEqual(
            [user["id"] for user in get("/friends/blocks", alice)], [bob_id]
        )
        self.assertEqual(send(alice, "block_bob"), 404)
        self.assertEqual(send(bob, "block_alice"), 404)
        for owner, peer_id in directions:
            self.assertEqual(get("/friends/", owner)["accepted"], [])
            self.assertEqual(get("/location/viewers", owner), [])
            self.assertEqual(
                self.request("POST", f"/location/share/{peer_id}", cookie=owner)[0], 403
            )
            self.assertEqual(
                self.request("GET", f"/meetups/{peer_id}", cookie=owner)[0], 403
            )
            self.assertEqual(
                self.request("PUT", f"/meetups/{peer_id}", cookie=owner, data=position)[
                    0
                ],
                403,
            )

        self.assertEqual(self.request("DELETE", block_path, cookie=alice)[0], 204)
        self.assertEqual(get("/friends/blocks", alice), [])
        for owner, _ in directions:
            self.assertEqual(get("/friends/", owner)["accepted"], [])
        connect()
        for owner, peer_id in directions:
            self.assertEqual(get("/location/viewers", owner), [])
            self.assertEqual(get(f"/meetups/{peer_id}", owner), [])

    def test_only_recipient_can_decline_and_only_while_pending(self):
        source_ip = "127.0.0.11"
        sender = self.register("decline_sender", source_ip=source_ip)
        recipient = self.register("decline_recipient", source_ip=source_ip)
        outsider = self.register("decline_outsider", source_ip=source_ip)

        def friends(cookie):
            status, data, _ = self.request("GET", "/friends/", cookie=cookie)
            self.assertEqual(status, 200)
            return data

        def send():
            self.assertEqual(
                self.request(
                    "POST",
                    "/friends/request",
                    cookie=sender,
                    data={"username": "decline_recipient"},
                )[0],
                202,
            )
            return friends(recipient)["pending_incoming"][0]["id"]

        request_id = send()
        path = f"/friends/request/{request_id}"
        self.assertEqual(self.request("DELETE", path)[0], 401)
        for cookie in (sender, outsider):
            self.assertEqual(self.request("DELETE", path, cookie=cookie)[0], 404)
        self.assertEqual(friends(recipient)["pending_incoming"][0]["id"], request_id)
        self.assertEqual(self.request("DELETE", path, cookie=recipient)[0], 204)
        self.assertEqual(friends(recipient)["pending_incoming"], [])
        self.assertEqual(friends(sender)["pending_outgoing"], [])
        self.assertEqual(self.request("DELETE", path, cookie=recipient)[0], 404)
        self.assertEqual(
            self.request("PUT", f"/friends/accept/{request_id}", cookie=recipient)[0],
            404,
        )

        accepted_id = send()
        self.assertEqual(
            self.request("PUT", f"/friends/accept/{accepted_id}", cookie=recipient)[0],
            200,
        )
        self.assertEqual(
            self.request("DELETE", f"/friends/request/{accepted_id}", cookie=recipient)[
                0
            ],
            404,
        )
        self.assertIn(
            accepted_id, [item["id"] for item in friends(recipient)["accepted"]]
        )

    def test_only_recipient_can_accept_pending_friend_request(self):
        sender = self.register("regression_sender", with_username=False)
        recipient = self.register("regression_recipient")
        outsider = self.register("regression_outsider")
        self.assertEqual(
            self.request(
                "POST",
                "/friends/request",
                cookie=sender,
                data={"username": "regression_recipient"},
            )[0],
            409,
        )
        status, listing, _ = self.request("GET", "/friends/", cookie=recipient)
        self.assertEqual(status, 200)
        self.assertEqual(listing["pending_incoming"], [])
        self.assertEqual(
            self.request(
                "PUT",
                "/users/me",
                cookie=sender,
                data={"username": "regression_sender"},
            )[0],
            200,
        )
        self.assertEqual(
            self.request(
                "POST",
                "/friends/request",
                cookie=sender,
                data={"username": "regression_recipient"},
            )[0],
            202,
        )
        status, listing, _ = self.request("GET", "/friends/", cookie=recipient)
        self.assertEqual(status, 200)
        self.assertEqual(len(listing["pending_incoming"]), 1)
        request_id = listing["pending_incoming"][0]["id"]
        path = f"/friends/accept/{request_id}"
        for cookie in (sender, outsider):
            self.assertEqual(self.request("PUT", path, cookie=cookie)[0], 404)
        self.assertEqual(self.request("PUT", path, cookie=recipient)[0], 200)
        self.assertEqual(self.request("PUT", path, cookie=recipient)[0], 404)
