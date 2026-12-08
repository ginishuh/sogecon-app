from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from http import HTTPStatus

import httpx
import pytest
from fastapi.testclient import TestClient

from apps.api import config, models, ratelimit
from apps.api.db import get_db
from apps.api.main import app
from apps.api.models_directory_view import DirectoryViewRequest
from tests.api.test_directory import _set_visibility


def _login_admin(client: TestClient) -> None:
    admin = client.post(
        "/auth/login",
        json={"student_id": "__seed__admin", "password": "__seed__"},
    )
    assert admin.status_code == HTTPStatus.OK


def _login_member(client: TestClient) -> None:
    member = client.post(
        "/auth/member/login",
        json={"student_id": "member001", "password": "memberpass"},
    )
    assert member.status_code == HTTPStatus.OK


def _backdate_created_at(request_id: int) -> None:
    override = app.dependency_overrides.get(get_db)
    if override is None:
        raise RuntimeError("get_db override not found")

    async def _update() -> None:
        async for db in override():
            row = await db.get(DirectoryViewRequest, request_id)
            if row is None:
                raise RuntimeError("view request not found")
            setattr(row, "created_at", datetime(2020, 1, 1, tzinfo=UTC))
            await db.commit()
            return
        raise RuntimeError("database session not available")

    asyncio.run(_update())


def _seed_pending_view_requests(target_id: int, count: int) -> None:
    override = app.dependency_overrides.get(get_db)
    if override is None:
        raise RuntimeError("get_db override not found")

    async def _insert() -> None:
        async for db in override():
            for index in range(count):
                member = models.Member(
                    student_id=f"pend{index:03d}",
                    email=f"pend{index:03d}@example.com",
                    name=f"대기{index:03d}",
                    cohort=2,
                    roles="member",
                    status="active",
                    visibility=models.Visibility.ALL,
                )
                db.add(member)
                await db.flush()
                db.add(
                    DirectoryViewRequest(
                        requester_id=member.id,
                        target_id=target_id,
                        status="pending",
                    )
                )
            await db.commit()
            return
        raise RuntimeError("database session not available")

    asyncio.run(_insert())


def _request_and_accept(client: TestClient, target_id: int) -> int:
    _login_admin(client)
    created = client.post(f"/members/{target_id}/view-requests")
    assert created.status_code == HTTPStatus.CREATED
    request_id = int(created.json()["id"])
    _login_member(client)
    accepted = client.post(f"/me/view-requests/{request_id}/accept")
    assert accepted.status_code == HTTPStatus.OK
    assert accepted.json()["status"] == "accepted"
    return int(request_id)


def test_directory_view_request_grants_details(
    admin_login: TestClient, member_login: TestClient
) -> None:
    client = member_login
    target_id = _set_visibility("member001", models.Visibility.PRIVATE)
    request_id = _request_and_accept(client, target_id)

    _login_admin(client)
    opened = client.get(f"/members/{target_id}")
    assert opened.status_code == HTTPStatus.OK
    opened_body = opened.json()
    assert opened_body["details_visible"] is True
    assert opened_body["email"] == "member@example.com"
    assert opened_body["view_request"] == "accepted"

    _login_member(client)
    revoked = client.post(f"/me/view-requests/{request_id}/revoke")
    assert revoked.status_code == HTTPStatus.OK
    assert revoked.json()["status"] == "revoked"
    inbox = client.get("/me/view-requests")
    assert inbox.json() == []

    _login_admin(client)
    locked = client.get(f"/members/{target_id}")
    assert locked.status_code == HTTPStatus.OK
    assert locked.json()["details_visible"] is False
    assert locked.json()["email"] is None
    assert locked.json()["view_request"] == "revoked"


def test_private_visibility_keeps_individual_grant(
    admin_login: TestClient,
    member_login: TestClient,
) -> None:
    client = member_login
    target_id = _set_visibility("member001", models.Visibility.PRIVATE)
    request_id = _request_and_accept(client, target_id)

    _login_member(client)
    opened_scope = client.put("/me/", json={"visibility": "all"})
    assert opened_scope.status_code == HTTPStatus.OK
    locked_again = client.put("/me/", json={"visibility": "private"})
    assert locked_again.status_code == HTTPStatus.OK
    assert locked_again.json()["visibility"] == "private"
    assert locked_again.json()["directory_consent_at"] is None

    inbox = client.get("/me/view-requests")
    assert inbox.status_code == HTTPStatus.OK
    assert inbox.json()[0]["id"] == request_id
    assert inbox.json()[0]["status"] == "accepted"

    _login_admin(client)
    still_open = client.get(f"/members/{target_id}")
    assert still_open.status_code == HTTPStatus.OK
    assert still_open.json()["details_visible"] is True
    assert still_open.json()["view_request"] == "accepted"


def test_declined_view_request_can_be_renewed(
    admin_login: TestClient, member_login: TestClient
) -> None:
    client = member_login
    target_id = _set_visibility("member001", models.Visibility.PRIVATE)
    _login_admin(client)
    created = client.post(f"/members/{target_id}/view-requests")
    assert created.status_code == HTTPStatus.CREATED
    request_id = created.json()["id"]

    _login_member(client)
    declined = client.post(f"/me/view-requests/{request_id}/decline")
    assert declined.status_code == HTTPStatus.OK
    assert client.get("/me/view-requests").json() == []
    _backdate_created_at(request_id)

    _login_admin(client)
    renewed = client.post(f"/members/{target_id}/view-requests")
    assert renewed.status_code == HTTPStatus.CREATED
    assert renewed.json()["status"] == "pending"
    assert renewed.json()["id"] == request_id
    assert renewed.json()["created_at"].startswith("2020") is False
    assert renewed.json()["decided_at"] is None

    _login_member(client)
    inbox = client.get("/me/view-requests")
    assert inbox.json()[0]["status"] == "pending"


def test_revoked_view_request_can_be_renewed(
    admin_login: TestClient, member_login: TestClient
) -> None:
    client = member_login
    target_id = _set_visibility("member001", models.Visibility.PRIVATE)
    request_id = _request_and_accept(client, target_id)
    _login_member(client)
    revoked = client.post(f"/me/view-requests/{request_id}/revoke")
    assert revoked.status_code == HTTPStatus.OK

    _login_admin(client)
    renewed = client.post(f"/members/{target_id}/view-requests")
    assert renewed.status_code == HTTPStatus.CREATED
    assert renewed.json()["status"] == "pending"


def test_revoke_requires_accepted_grant(
    admin_login: TestClient, member_login: TestClient
) -> None:
    client = member_login
    target_id = _set_visibility("member001", models.Visibility.PRIVATE)
    _login_admin(client)
    created = client.post(f"/members/{target_id}/view-requests")
    request_id = created.json()["id"]
    _login_member(client)
    response = client.post(f"/me/view-requests/{request_id}/revoke")
    assert response.status_code == HTTPStatus.CONFLICT
    assert response.json()["code"] == "view_request_not_accepted"


def test_inbox_keeps_accepted_grant_when_pending_hits_limit(
    admin_login: TestClient, member_login: TestClient
) -> None:
    client = member_login
    target_id = _set_visibility("member001", models.Visibility.PRIVATE)
    request_id = _request_and_accept(client, target_id)
    _seed_pending_view_requests(target_id, 50)

    _login_member(client)
    inbox = client.get("/me/view-requests")
    assert inbox.status_code == HTTPStatus.OK
    rows = inbox.json()
    accepted = [row for row in rows if row["id"] == request_id]
    assert len(accepted) == 1
    assert accepted[0]["status"] == "accepted"
    assert sum(1 for row in rows if row["status"] == "pending") == 50
    assert rows[-1]["id"] == request_id

    revoked = client.post(f"/me/view-requests/{request_id}/revoke")
    assert revoked.status_code == HTTPStatus.OK
    assert revoked.json()["status"] == "revoked"


def test_directory_view_request_self_rejected(member_login: TestClient) -> None:
    me = member_login.get("/me/")
    assert me.status_code == HTTPStatus.OK
    member_id = me.json()["id"]
    response = member_login.post(f"/members/{member_id}/view-requests")
    assert response.status_code == HTTPStatus.FORBIDDEN
    assert response.json()["code"] == "view_request_self_not_allowed"


def test_directory_view_request_duplicate_pending(
    admin_login: TestClient, member_login: TestClient
) -> None:
    client = member_login
    target_id = _set_visibility("member001", models.Visibility.PRIVATE)
    _login_admin(client)
    created = client.post(f"/members/{target_id}/view-requests")
    assert created.status_code == HTTPStatus.CREATED
    duplicate = client.post(f"/members/{target_id}/view-requests")
    assert duplicate.status_code == HTTPStatus.CONFLICT
    assert duplicate.json()["code"] == "view_request_already_pending"


def _seed_private_targets(count: int) -> list[int]:
    override = app.dependency_overrides.get(get_db)
    if override is None:
        raise RuntimeError("get_db override not found")

    async def _insert() -> list[int]:
        ids: list[int] = []
        async for db in override():
            for index in range(count):
                member = models.Member(
                    student_id=f"rl_target_{index:03d}",
                    email=f"rl_target_{index:03d}@example.com",
                    name=f"대상{index:03d}",
                    cohort=9,
                    roles="member",
                    status="active",
                    visibility=models.Visibility.PRIVATE,
                )
                db.add(member)
                await db.flush()
                assert member.id is not None
                ids.append(int(member.id))
            await db.commit()
            return ids
        raise RuntimeError("database session not available")

    return asyncio.run(_insert())


def test_directory_view_request_rate_limit_shared_across_targets_and_ips(
    member_login: TestClient,
    enable_rate_limit: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("RATE_LIMIT_VIEW_REQUEST", "2/minute")
    config.reset_settings_cache()
    target_ids = _seed_private_targets(4)

    async def _run() -> tuple[list[int], int, int]:
        transport_a = httpx.ASGITransport(app=app, client=("198.51.100.10", 40001))
        async with httpx.AsyncClient(
            transport=transport_a, base_url="http://testserver"
        ) as hc:
            login = await hc.post(
                "/auth/member/login",
                json={"student_id": "member001", "password": "memberpass"},
            )
            assert login.status_code == HTTPStatus.OK

            before_cache = len(ratelimit._consume_cache)
            statuses: list[int] = []
            for tid in target_ids[:3]:
                res = await hc.post(f"/members/{tid}/view-requests")
                statuses.append(res.status_code)
            after_cache = len(ratelimit._consume_cache)

        # 같은 회원이 다른 IP로 접속해도 회원 단위 공용 한도에 걸려야 한다.
        transport_b = httpx.ASGITransport(app=app, client=("198.51.100.11", 40002))
        async with httpx.AsyncClient(
            transport=transport_b, base_url="http://testserver"
        ) as hc_b:
            login_b = await hc_b.post(
                "/auth/member/login",
                json={"student_id": "member001", "password": "memberpass"},
            )
            assert login_b.status_code == HTTPStatus.OK
            fourth = await hc_b.post(f"/members/{target_ids[3]}/view-requests")

        return statuses, after_cache - before_cache, fourth.status_code

    statuses, cache_growth, fourth_status = asyncio.run(_run())
    assert statuses == [
        HTTPStatus.CREATED,
        HTTPStatus.CREATED,
        HTTPStatus.TOO_MANY_REQUESTS,
    ]
    assert fourth_status == HTTPStatus.TOO_MANY_REQUESTS
    # target_id마다 consume_limit 캐시가 늘어나면 안 된다 (최대 IP+member 2개).
    assert cache_growth <= 2


def test_directory_view_request_ip_limit_independent_across_members(
    admin_login: TestClient,
    member_login: TestClient,
    enable_rate_limit: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """각 회원의 개인 한도는 남았지만 같은 IP 합산 한도에서 429가 발생해야 한다."""
    monkeypatch.setenv("RATE_LIMIT_VIEW_REQUEST", "2/minute")
    config.reset_settings_cache()
    target_ids = _seed_private_targets(3)

    async def _run() -> list[int]:
        shared_ip = ("198.51.100.20", 40100)
        statuses: list[int] = []

        # 회원 1: 같은 IP에서 2건(개인 한도 2/2, IP 한도 2/2)
        transport_m1 = httpx.ASGITransport(app=app, client=shared_ip)
        async with httpx.AsyncClient(
            transport=transport_m1, base_url="http://testserver"
        ) as hc1:
            r1 = await hc1.post(
                "/auth/member/login",
                json={"student_id": "member001", "password": "memberpass"},
            )
            assert r1.status_code == HTTPStatus.OK
            for tid in target_ids[:2]:
                res = await hc1.post(f"/members/{tid}/view-requests")
                statuses.append(res.status_code)

        # 회원 2(__seed__admin): 개인 한도는 0/2지만 같은 IP 한도(2/2)에 걸려 429
        transport_m2 = httpx.ASGITransport(app=app, client=shared_ip)
        async with httpx.AsyncClient(
            transport=transport_m2, base_url="http://testserver"
        ) as hc2:
            r2 = await hc2.post(
                "/auth/login",
                json={"student_id": "__seed__admin", "password": "__seed__"},
            )
            assert r2.status_code == HTTPStatus.OK
            res3 = await hc2.post(f"/members/{target_ids[2]}/view-requests")
            statuses.append(res3.status_code)

        return statuses

    assert asyncio.run(_run()) == [
        HTTPStatus.CREATED,
        HTTPStatus.CREATED,
        HTTPStatus.TOO_MANY_REQUESTS,
    ]
