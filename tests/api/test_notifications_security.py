"""Web Push endpoint SSRF 방어, 리다이렉트 차단, 발송 타임아웃·스케줄러 회귀 테스트."""

from __future__ import annotations

import asyncio
import base64
import socket
from datetime import UTC, datetime, timedelta
from http import HTTPStatus
from typing import Any, override

import pytest
import requests
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from py_vapid import Vapid
from requests.adapters import BaseAdapter
from sqlalchemy import select

from apps.api import models
from apps.api.config import reset_settings_cache
from apps.api.db import get_db
from apps.api.main import app
from apps.api.push_endpoint import PUSH_REQUEST_TIMEOUT, NoRedirectPushSession
from apps.api.repositories import notifications as subs_repo
from apps.api.repositories import scheduled_notifications as scheduled_repo
from apps.api.services import scheduled_delivery_service as delivery_svc
from apps.api.services import scheduled_notifications_service as sched_svc
from apps.api.services.notifications_service import PyWebPushProvider
from tests.api.problem_assertions import assert_problem_code


def _generate_vapid_and_subscription_keys() -> tuple[str, str, str]:
    vapid = Vapid()
    vapid.generate_keys()
    private_der = vapid.private_key.private_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    private_b64 = base64.urlsafe_b64encode(private_der).rstrip(b"=").decode("ascii")

    client_key = ec.generate_private_key(ec.SECP256R1())
    public_bytes = client_key.public_key().public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )
    p256dh = base64.urlsafe_b64encode(public_bytes).rstrip(b"=").decode("ascii")
    auth = base64.urlsafe_b64encode(b"0123456789abcdef").rstrip(b"=").decode("ascii")
    return private_b64, p256dh, auth


class _RecordingAdapter(BaseAdapter):
    """외부 네트워크 직전 HTTPAdapter 경계에서 실제 요청·응답을 기록한다."""

    def __init__(
        self,
        *,
        status_code: int,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__()
        self._status_code = status_code
        self._headers = headers or {}
        self.calls: list[dict[str, Any]] = []

    @override
    def send(
        self,
        request: requests.PreparedRequest,
        stream: bool = False,
        timeout: float | tuple[float, float] | tuple[float, None] | None = None,
        verify: bool | str = True,
        cert: bytes | str | tuple[bytes | str, bytes | str] | None = None,
        proxies: Any = None,
    ) -> requests.Response:
        self.calls.append(
            {
                "url": request.url,
                "method": request.method,
                "timeout": timeout,
                "proxies": dict(proxies or {}),
            }
        )
        response = requests.Response()
        response.status_code = self._status_code
        response.reason = "OK" if self._status_code < HTTPStatus.BAD_REQUEST else "ERR"
        response.url = request.url or ""
        response.request = request
        response.headers.update(self._headers)
        response._content = b""
        return response

    def close(self) -> None:
        return None


@pytest.mark.parametrize(
    "bad_endpoint",
    [
        "http://127.0.0.1:3001/healthz",
        "http://alumni-api:3001/healthz",
        "http://fcm.googleapis.com/fcm/send/insecure",
        "https://127.0.0.1/fcm/send/local",
        "https://169.254.169.254/latest/meta-data/",
        "https://[::1]/fcm/send/ipv6",
        "https://evil.example/push/1",
        "https://fcm.googleapis.com.evil.example/fcm/send/1",
        "https://user:pass@fcm.googleapis.com/fcm/send/1",
        "https://fcm.googleapis.com:8443/fcm/send/1",
    ],
)
def test_subscription_rejects_disallowed_or_internal_endpoints(
    member_login: TestClient,
    bad_endpoint: str,
) -> None:
    res = member_login.post(
        "/notifications/subscriptions",
        json={"endpoint": bad_endpoint, "p256dh": "k1", "auth": "a1"},
    )
    assert res.status_code == HTTPStatus.UNPROCESSABLE_ENTITY
    assert_problem_code(res.json(), "invalid_push_endpoint")


@pytest.mark.parametrize(
    "allowed_endpoint",
    [
        "https://fcm.googleapis.com/fcm/send/token-1",
        "https://updates.push.services.mozilla.com/wpush/v2/token-2",
        "https://web.push.apple.com/Qtoken-3",
        "https://wns2-sg2p.notify.windows.com/w/?token=4",
    ],
)
def test_subscription_allows_known_push_provider_endpoints(
    member_login: TestClient,
    allowed_endpoint: str,
) -> None:
    res = member_login.post(
        "/notifications/subscriptions",
        json={"endpoint": allowed_endpoint, "p256dh": "k1", "auth": "a1"},
    )
    assert res.status_code == HTTPStatus.NO_CONTENT


def _make_sub(
    endpoint: str, *, p256dh: str = "k", auth: str = "a"
) -> models.PushSubscription:
    return models.PushSubscription(
        endpoint=endpoint,
        endpoint_hash=subs_repo.hash_endpoint(endpoint),
        p256dh=p256dh,
        auth=auth,
    )


def test_provider_blocks_disallowed_stored_endpoint_before_webpush(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("VAPID_PRIVATE_KEY", "test-private-key")
    reset_settings_cache()
    try:
        provider = PyWebPushProvider()
        called = False

        def _fake_webpush(**_kwargs: Any) -> Any:
            nonlocal called
            called = True
            raise AssertionError("webpush must not be called for disallowed endpoint")

        provider._webpush = _fake_webpush
        outcome = provider.send_detailed(
            _make_sub("http://127.0.0.1:3001/healthz"),
            {"title": "t", "body": "b"},
        )
        assert outcome.ok is False
        assert outcome.status_code is None
        assert outcome.rejected is True
        assert outcome.retryable is False
        assert outcome.uncertain is False
        assert called is False
    finally:
        reset_settings_cache()


def test_provider_blocks_private_dns_resolution_before_webpush(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("VAPID_PRIVATE_KEY", "test-private-key")
    reset_settings_cache()
    try:
        monkeypatch.setattr(
            socket,
            "getaddrinfo",
            lambda *_args, **_kwargs: [
                (
                    socket.AF_INET6,
                    socket.SOCK_STREAM,
                    6,
                    "",
                    ("::ffff:127.0.0.1", 443, 0, 0),
                )
            ],
        )
        provider = PyWebPushProvider()
        called = False

        def _fake_webpush(**_kwargs: Any) -> Any:
            nonlocal called
            called = True
            raise AssertionError("webpush must not be called when DNS resolves private")

        provider._webpush = _fake_webpush
        outcome = provider.send_detailed(
            _make_sub("https://fcm.googleapis.com/fcm/send/rebinding"),
            {"title": "t", "body": "b"},
        )
        assert outcome.ok is False
        assert outcome.status_code is None
        assert outcome.rejected is True
        assert outcome.retryable is False
        assert outcome.uncertain is False
        assert called is False
    finally:
        reset_settings_cache()


def test_provider_real_pywebpush_adapter_preserves_201_and_302_without_redirect(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    private_pem, p256dh, auth = _generate_vapid_and_subscription_keys()
    monkeypatch.setenv("VAPID_PRIVATE_KEY", private_pem)
    monkeypatch.setenv("VAPID_SUBJECT", "mailto:security@example.com")
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:9999")
    reset_settings_cache()
    try:
        monkeypatch.setattr(
            socket,
            "getaddrinfo",
            lambda *_args, **_kwargs: [
                (
                    socket.AF_INET,
                    socket.SOCK_STREAM,
                    6,
                    "",
                    ("142.250.196.106", 443),
                )
            ],
        )
        endpoint = "https://fcm.googleapis.com/fcm/send/real-adapter"
        sub = _make_sub(endpoint, p256dh=p256dh, auth=auth)

        # 1) 201 정상 응답 검증 (요청 1회, 유한 timeout, 환경 프록시 무시)
        adapter_ok = _RecordingAdapter(status_code=HTTPStatus.CREATED)
        original_init = NoRedirectPushSession.__init__

        def _mount_ok(self: NoRedirectPushSession) -> None:
            original_init(self)
            self.mount("https://", adapter_ok)

        monkeypatch.setattr(NoRedirectPushSession, "__init__", _mount_ok)
        provider = PyWebPushProvider()
        ok, status = provider.send(sub, {"title": "t", "body": "b"})
        assert (ok, status) == (True, HTTPStatus.CREATED)
        assert len(adapter_ok.calls) == 1
        assert adapter_ok.calls[0]["timeout"] == PUSH_REQUEST_TIMEOUT
        assert adapter_ok.calls[0]["proxies"] == {}

        # 2) Location이 있는 302 리다이렉트 응답 → 추적 0회, 실제 302 상태코드 보존
        adapter_redirect = _RecordingAdapter(
            status_code=HTTPStatus.FOUND,
            headers={"Location": "http://127.0.0.1:3001/healthz"},
        )

        def _mount_redirect(self: NoRedirectPushSession) -> None:
            original_init(self)
            self.mount("https://", adapter_redirect)

        monkeypatch.setattr(NoRedirectPushSession, "__init__", _mount_redirect)
        outcome = provider.send_detailed(sub, {"title": "t", "body": "b"})
        assert outcome.ok is False
        assert outcome.status_code == HTTPStatus.FOUND
        assert outcome.rejected is True
        assert outcome.retryable is False
        assert outcome.uncertain is False
        assert len(adapter_redirect.calls) == 1
        assert adapter_redirect.calls[0]["url"] == endpoint
        assert adapter_redirect.calls[0]["timeout"] == PUSH_REQUEST_TIMEOUT
        assert adapter_redirect.calls[0]["proxies"] == {}
    finally:
        reset_settings_cache()


def test_scheduled_delivery_recovers_after_transient_dns_and_abandons_blocked(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    private_pem, p256dh, auth = _generate_vapid_and_subscription_keys()
    monkeypatch.setenv("VAPID_PRIVATE_KEY", private_pem)
    monkeypatch.setenv("VAPID_SUBJECT", "mailto:security@example.com")
    reset_settings_cache()
    override = app.dependency_overrides.get(get_db)
    assert override is not None

    valid_endpoint = "https://fcm.googleapis.com/fcm/send/dns-recover"
    blocked_endpoint = "http://127.0.0.1:3001/healthz"

    async def _run() -> None:
        async for db in override():
            event = models.Event(
                title="DNS Recovery Event",
                starts_at=datetime.now(UTC) + timedelta(days=1),
                ends_at=datetime.now(UTC) + timedelta(days=1, hours=2),
                location="Main Hall",
                capacity=100,
            )
            db.add(event)
            await db.flush()
            log = models.ScheduledNotificationLog(
                event_id=event.id,
                d_type="d-1",
                scheduled_at=datetime.now(UTC),
                status="in_progress",
            )
            db.add(log)
            await db.flush()
            assert log.id is not None

            valid_sub = _make_sub(valid_endpoint, p256dh=p256dh, auth=auth)
            blocked_sub = _make_sub(blocked_endpoint, p256dh=p256dh, auth=auth)
            await scheduled_repo.ensure_deliveries(
                db,
                scheduled_log_id=int(log.id),
                endpoint_hashes=[
                    str(valid_sub.endpoint_hash),
                    str(blocked_sub.endpoint_hash),
                ],
            )

            # 1차 실행: 정상 구독 DNS 일시 실패, 차단 구독은 즉시 abandoned
            def _dns_fail(*_args: Any, **_kwargs: Any) -> list[Any]:
                raise socket.gaierror("temporary dns failure")

            monkeypatch.setattr(socket, "getaddrinfo", _dns_fail)
            provider = PyWebPushProvider()
            accepted1, failed1 = await delivery_svc.send_batch_chunk(
                db,
                provider,
                [valid_sub, blocked_sub],
                {"title": "t", "body": "b"},
                delivery_svc.DeliveryBatchConfig(
                    max_retries=0,
                    scheduled_log_id=int(log.id),
                ),
            )
            assert (accepted1, failed1) == (0, 2)

            rows1 = (
                await db.execute(
                    select(models.ScheduledNotificationDelivery).where(
                        models.ScheduledNotificationDelivery.scheduled_log_id
                        == int(log.id)
                    )
                )
            ).scalars().all()
            status_by_hash1 = {str(r.endpoint_hash): str(r.status) for r in rows1}
            # 일시적 DNS 실패는 unknown이 아니라 재시도 가능한 failed로 남아야 한다.
            assert status_by_hash1[str(valid_sub.endpoint_hash)] == "failed"
            # 차단 대상 endpoint는 영구 거절(rejected)되어 재시도하지 않는다.
            assert status_by_hash1[str(blocked_sub.endpoint_hash)] == "rejected"

            # 2차 실행: DNS 회복 후 정상 구독만 재시도되어 completed로 완료된다.
            monkeypatch.setattr(
                socket,
                "getaddrinfo",
                lambda *_args, **_kwargs: [
                    (
                        socket.AF_INET,
                        socket.SOCK_STREAM,
                        6,
                        "",
                        ("142.250.196.106", 443),
                    )
                ],
            )
            adapter_ok = _RecordingAdapter(status_code=HTTPStatus.CREATED)
            original_init = NoRedirectPushSession.__init__

            def _mount_ok(
                self: NoRedirectPushSession,
                _orig: Any = original_init,
                _adapter: BaseAdapter = adapter_ok,
            ) -> None:
                _orig(self)
                self.mount("https://", _adapter)

            monkeypatch.setattr(NoRedirectPushSession, "__init__", _mount_ok)
            accepted2, failed2 = await delivery_svc.send_batch_chunk(
                db,
                PyWebPushProvider(),
                [valid_sub, blocked_sub],
                {"title": "t", "body": "b"},
                delivery_svc.DeliveryBatchConfig(
                    max_retries=0,
                    scheduled_log_id=int(log.id),
                ),
            )
            assert (accepted2, failed2) == (1, 0)
            assert len(adapter_ok.calls) == 1

            rows2 = (
                await db.execute(
                    select(models.ScheduledNotificationDelivery).where(
                        models.ScheduledNotificationDelivery.scheduled_log_id
                        == int(log.id)
                    )
                )
            ).scalars().all()
            status_by_hash2 = {str(r.endpoint_hash): str(r.status) for r in rows2}
            assert status_by_hash2[str(valid_sub.endpoint_hash)] == "completed"
            assert status_by_hash2[str(blocked_sub.endpoint_hash)] == "rejected"
            return

    try:
        asyncio.run(_run())
    finally:
        reset_settings_cache()


def test_provider_connection_stage_dns_error_is_retryable_not_unknown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    private_b64, p256dh, auth = _generate_vapid_and_subscription_keys()
    monkeypatch.setenv("VAPID_PRIVATE_KEY", private_b64)
    monkeypatch.setenv("VAPID_SUBJECT", "mailto:security@example.com")
    reset_settings_cache()
    try:
        dns_calls = 0

        def _flaky_getaddrinfo(*_args: Any, **_kwargs: Any) -> list[Any]:
            nonlocal dns_calls
            dns_calls += 1
            if dns_calls == 1:
                return [
                    (
                        socket.AF_INET,
                        socket.SOCK_STREAM,
                        6,
                        "",
                        ("142.250.196.106", 443),
                    )
                ]
            raise socket.gaierror(socket.EAI_AGAIN, "Temporary DNS failure")

        monkeypatch.setattr(socket, "getaddrinfo", _flaky_getaddrinfo)
        provider = PyWebPushProvider()
        sub = _make_sub(
            "https://fcm.googleapis.com/fcm/send/connect-dns-fail",
            p256dh=p256dh,
            auth=auth,
        )
        outcome = provider.send_detailed(sub, {"title": "t", "body": "b"})
        assert dns_calls >= 2
        assert outcome.ok is False
        assert outcome.status_code is None
        assert outcome.retryable is True
        assert outcome.uncertain is False
        assert outcome.rejected is False

        # 반면 전송 후 ReadTimeout은 중복 발송 방지를 위해 uncertain=True를 유지한다.
        def _timeout_webpush(**_kwargs: Any) -> Any:
            raise requests.exceptions.ReadTimeout("read timed out")

        monkeypatch.setattr(
            socket,
            "getaddrinfo",
            lambda *_args, **_kwargs: [
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("142.250.196.106", 443))
            ],
        )
        provider._webpush = _timeout_webpush
        timeout_outcome = provider.send_detailed(sub, {"title": "t", "body": "b"})
        assert timeout_outcome.ok is False
        assert timeout_outcome.uncertain is True
        assert timeout_outcome.retryable is False
    finally:
        reset_settings_cache()


def test_process_single_event_counts_rejected_active_subscription_as_failed(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    private_b64, p256dh, auth = _generate_vapid_and_subscription_keys()
    monkeypatch.setenv("VAPID_PRIVATE_KEY", private_b64)
    monkeypatch.setenv("VAPID_SUBJECT", "mailto:security@example.com")
    reset_settings_cache()
    override = app.dependency_overrides.get(get_db)
    assert override is not None

    async def _run() -> None:
        async for db in override():
            member = models.Member(
                student_id="legacy-blk-01",
                email="legacy-blocked@example.com",
                name="Legacy",
                cohort=1,
                roles="member",
                status="active",
            )
            db.add(member)
            await db.flush()
            blocked_endpoint = "http://127.0.0.1:3001/healthz"
            await subs_repo.upsert_subscription(
                db,
                {
                    "endpoint": blocked_endpoint,
                    "p256dh": p256dh,
                    "auth": auth,
                },
                actor_member_id=int(member.id),
            )
            event = models.Event(
                title="Blocked Legacy Sub Event",
                starts_at=datetime.now(UTC) + timedelta(days=1),
                ends_at=datetime.now(UTC) + timedelta(days=1, hours=2),
                location="Hall",
                capacity=50,
            )
            db.add(event)
            await db.commit()
            await db.refresh(event)

            provider = PyWebPushProvider()
            res1 = await sched_svc.process_single_event(
                db, provider, event, "d-1"
            )
            assert not res1.skipped
            assert res1.accepted == 0
            assert res1.failed == 1

            log = (
                await db.execute(
                    select(models.ScheduledNotificationLog).where(
                        models.ScheduledNotificationLog.event_id == event.id
                    )
                )
            ).scalar_one()
            assert log.status == "failed"
            assert log.accepted_count == 0
            assert log.failed_count == 1

            delivery = (
                await db.execute(
                    select(models.ScheduledNotificationDelivery).where(
                        models.ScheduledNotificationDelivery.scheduled_log_id == log.id
                    )
                )
            ).scalar_one()
            assert delivery.status == "rejected"
            assert delivery.attempts == 1

            # 재실행 시 rejected 행은 다시 claim·시도되지 않지만
            # failed_count=1은 유지된다.
            res2 = await sched_svc.process_single_event(
                db, provider, event, "d-1"
            )
            assert not res2.skipped
            assert res2.accepted == 0
            assert res2.failed == 1
            await db.refresh(delivery)
            assert delivery.attempts == 1
            return

    try:
        asyncio.run(_run())
    finally:
        reset_settings_cache()


def test_provider_crypto_error_matches_scheduled_failed_policy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("PUSH_ENCRYPT_AT_REST", "true")
    monkeypatch.setenv(
        "PUSH_KEK", base64.b64encode(b"0123456789abcdef0123456789abcdef").decode()
    )
    reset_settings_cache()
    try:
        provider = PyWebPushProvider()
        outcome = provider.send_detailed(
            _make_sub("enc:v1:corrupted-ciphertext"),
            {"title": "t", "body": "b"},
        )
        assert outcome.ok is False
        assert outcome.status_code is None
        assert outcome.retryable is False
        assert outcome.uncertain is False
        assert outcome.rejected is False
    finally:
        reset_settings_cache()


def _mount_public_fcm_ok_adapter(
    monkeypatch: pytest.MonkeyPatch,
) -> _RecordingAdapter:
    orig_getaddrinfo = socket.getaddrinfo

    def _selective_getaddrinfo(
        host: Any, port: Any, *args: Any, **kwargs: Any
    ) -> list[Any]:
        if host == "fcm.googleapis.com":
            return [
                (
                    socket.AF_INET,
                    socket.SOCK_STREAM,
                    6,
                    "",
                    ("142.250.196.106", 443),
                )
            ]
        return orig_getaddrinfo(host, port, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", _selective_getaddrinfo)
    adapter_ok = _RecordingAdapter(status_code=HTTPStatus.CREATED)
    original_init = NoRedirectPushSession.__init__

    def _mount_ok(
        self: NoRedirectPushSession,
        _orig: Any = original_init,
        _adapter: BaseAdapter = adapter_ok,
    ) -> None:
        _orig(self)
        self.mount("https://", _adapter)

    monkeypatch.setattr(NoRedirectPushSession, "__init__", _mount_ok)
    return adapter_ok


@pytest.mark.parametrize("remove_peer", [False, True])
def test_removed_rejected_subscription_converges_consistently(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    remove_peer: bool,
) -> None:
    private_b64, p256dh, auth = _generate_vapid_and_subscription_keys()
    monkeypatch.setenv("VAPID_PRIVATE_KEY", private_b64)
    monkeypatch.setenv("VAPID_SUBJECT", "mailto:security@example.com")
    reset_settings_cache()
    adapter_ok = _mount_public_fcm_ok_adapter(monkeypatch)
    override = app.dependency_overrides.get(get_db)
    assert override is not None

    async def _run() -> None:
        async for db in override():
            member_a = models.Member(
                student_id="rej-rm-a",
                email="rej-rm-a@example.com",
                name="Blocked",
                cohort=1,
                roles="member",
                status="active",
            )
            member_b = models.Member(
                student_id="rej-rm-b",
                email="rej-rm-b@example.com",
                name="Peer",
                cohort=1,
                roles="member",
                status="active",
            )
            db.add_all([member_a, member_b])
            await db.flush()
            blocked_ep = "http://127.0.0.1:3001/healthz"
            peer_ep = "https://fcm.googleapis.com/fcm/send/peer-ok-sub"
            await subs_repo.upsert_subscription(
                db,
                {"endpoint": blocked_ep, "p256dh": p256dh, "auth": auth},
                actor_member_id=int(member_a.id),
            )
            await subs_repo.upsert_subscription(
                db,
                {"endpoint": peer_ep, "p256dh": p256dh, "auth": auth},
                actor_member_id=int(member_b.id),
            )
            event = models.Event(
                title="Rejected Removal Consistency Event",
                starts_at=datetime.now(UTC) + timedelta(days=1),
                ends_at=datetime.now(UTC) + timedelta(days=1, hours=2),
                location="Hall",
                capacity=50,
            )
            db.add(event)
            await db.commit()
            await db.refresh(event)

            provider = PyWebPushProvider()
            res1 = await sched_svc.process_single_event(db, provider, event, "d-1")
            assert not res1.skipped
            assert (res1.accepted, res1.failed) == (1, 1)
            assert len(adapter_ok.calls) == 1

            # 거절된 A 제거 (remove_peer=True면 B까지 제거해 빈 대상 재실행 검증)
            hashes_to_remove = [subs_repo.hash_endpoint(blocked_ep)]
            if remove_peer:
                hashes_to_remove.append(subs_repo.hash_endpoint(peer_ep))
            await subs_repo.remove_by_endpoint_hashes(db, hashes_to_remove)

            res2 = await sched_svc.process_single_event(db, provider, event, "d-1")
            assert not res2.skipped
            assert (res2.accepted, res2.failed) == (1, 0)
            assert len(adapter_ok.calls) == 1

            log = (
                await db.execute(
                    select(models.ScheduledNotificationLog).where(
                        models.ScheduledNotificationLog.event_id == event.id
                    )
                )
            ).scalar_one()
            assert (log.status, log.accepted_count, log.failed_count) == (
                "completed",
                1,
                0,
            )

            rows = (
                await db.execute(
                    select(models.ScheduledNotificationDelivery).where(
                        models.ScheduledNotificationDelivery.scheduled_log_id == log.id
                    )
                )
            ).scalars().all()
            status_by_hash = {str(r.endpoint_hash): str(r.status) for r in rows}
            assert status_by_hash[subs_repo.hash_endpoint(blocked_ep)] == "abandoned"
            assert status_by_hash[subs_repo.hash_endpoint(peer_ep)] == "completed"
            return

    try:
        asyncio.run(_run())
    finally:
        reset_settings_cache()
