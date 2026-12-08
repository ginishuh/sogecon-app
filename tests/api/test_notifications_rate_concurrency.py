from __future__ import annotations

import asyncio
from http import HTTPStatus

import httpx
import pytest
from fastapi.testclient import TestClient

from apps.api import models
from apps.api.main import app
from apps.api.routers import notifications as router_mod
from apps.api.services.notifications_service import PushProvider


@pytest.fixture()
def anyio_backend() -> str:
    return "asyncio"


class _DummyProvider(PushProvider):
    def send(
        self, sub: models.PushSubscription, payload: dict[str, object]
    ) -> tuple[bool, int | None]:
        return (True, 201)

    async def send_async(
        self, sub: models.PushSubscription, payload: dict[str, object]
    ) -> tuple[bool, int | None]:
        return self.send(sub, payload)


@pytest.mark.anyio
async def test_admin_send_rate_limit_concurrent(
    admin_login: TestClient, enable_rate_limit: None
) -> None:
    def _provider_override() -> _DummyProvider:
        return _DummyProvider()

    app.dependency_overrides[router_mod.get_push_provider] = _provider_override
    try:
        transport = httpx.ASGITransport(app=app, client=("5.6.7.8", 55555))
        async with httpx.AsyncClient(
            transport=transport, base_url="http://local"
        ) as hc:
            rc_login = await hc.post(
                "/auth/login",
                json={"student_id": "__seed__admin", "password": "__seed__"},
            )
            assert rc_login.status_code == HTTPStatus.OK

            # 한 세션에 구독 하나 등록
            rs = await hc.post(
                "/notifications/subscriptions",
                json={
                    "endpoint": "https://fcm.googleapis.com/fcm/send/conc",
                    "p256dh": "k",
                    "auth": "a",
                },
            )
            assert rs.status_code == HTTPStatus.NO_CONTENT

            payload = {"title": "t", "body": "b"}

            async def _send() -> int:
                r = await hc.post(
                    "/notifications/admin/notifications/send", json=payload
                )
                return r.status_code

            # 6/minute 제한: 동시 7요청 → 최소 1개는 429
            statuses = await asyncio.gather(*[_send() for _ in range(7)])
            assert list(statuses).count(HTTPStatus.TOO_MANY_REQUESTS) >= 1
            assert list(statuses).count(HTTPStatus.ACCEPTED) <= 6
    finally:
        app.dependency_overrides.pop(router_mod.get_push_provider, None)
