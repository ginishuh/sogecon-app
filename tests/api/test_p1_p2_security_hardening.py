"""P1/P2 보안 하드닝(SEC-02, SEC-05~SEC-11) 및 종료 행사 RSVP 차단 회귀 테스트."""

from __future__ import annotations

import asyncio
import datetime as dt
import re
from collections.abc import Awaitable, Callable
from datetime import timedelta
from email.message import EmailMessage
from http import HTTPStatus
from typing import Any

import bcrypt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from apps.api import models
from apps.api.config import reset_settings_cache
from apps.api.db import get_db
from apps.api.main import app
from apps.api.routers.notifications import get_push_provider
from apps.api.services import auth_service, email_service, events_service
from tests.api.problem_assertions import assert_problem_code

_RESET_TOKEN_RE = re.compile(r"/reset-password#token=([A-Za-z0-9_\-.]+)")


def _run_db(op: Callable[[AsyncSession], Awaitable[Any]]) -> Any:
    override = app.dependency_overrides[get_db]

    async def _inner() -> Any:
        async for session in override():
            return await op(session)
        raise RuntimeError("db session missing")

    return asyncio.run(_inner())


def _seed_member(
    *,
    student_id: str,
    password: str = "validpass123",
    roles: str = "member",
    status: str = "active",
    visibility: models.Visibility = models.Visibility.ALL,
) -> int:
    async def _seed(session: AsyncSession) -> int:
        member = models.Member(
            student_id=student_id,
            email=f"{student_id}@example.com",
            name=student_id,
            cohort=2024,
            roles=roles,
            status=status,
            visibility=visibility,
        )
        session.add(member)
        await session.flush()
        session.add(
            models.MemberAuth(
                member_id=member.id,
                student_id=student_id,
                password_hash=bcrypt.hashpw(
                    password.encode("utf-8"), bcrypt.gensalt()
                ).decode("utf-8"),
            )
        )
        await session.commit()
        assert member.id is not None
        return int(member.id)

    return int(_run_db(_seed))


def _configure_smtp(monkeypatch: pytest.MonkeyPatch) -> list[EmailMessage]:
    monkeypatch.setenv("SMTP_USERNAME", "office@test.example.com")
    monkeypatch.setenv("SMTP_PASSWORD", "app-pass")
    monkeypatch.setenv("SMTP_FROM_EMAIL", "office@test.example.com")
    monkeypatch.setenv("PUBLIC_SITE_URL", "https://sogangeconomics.com")
    reset_settings_cache()
    sent: list[EmailMessage] = []
    monkeypatch.setattr(
        email_service, "deliver_message", lambda msg, settings=None: sent.append(msg)
    )
    return sent


# ── SEC-02: 복구 이메일 변경 재인증 + 재설정 토큰 email_fp 바인딩 ─────────────


def test_sec02_email_change_requires_current_password_and_invalidates_reset_token(
    member_login: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    sent = _configure_smtp(monkeypatch)
    req = member_login.post(
        "/auth/member/password-reset/request",
        json={"student_id": "member001", "email": "member@example.com"},
    )
    assert req.status_code == HTTPStatus.ACCEPTED
    body = sent[0].get_body(preferencelist=("plain",))
    assert body is not None
    match = _RESET_TOKEN_RE.search(body.get_content())
    assert match is not None
    reset_token = match.group(1)

    # 현재 비밀번호 없이 이메일 변경 차단
    no_pw = member_login.put("/me/", json={"email": "new-sec02@example.com"})
    assert no_pw.status_code == HTTPStatus.FORBIDDEN
    assert_problem_code(no_pw.json(), "password_reauth_required")

    # 틀린 비밀번호로 이메일 변경 차단
    wrong_pw = member_login.put(
        "/me/",
        json={"email": "new-sec02@example.com", "current_password": "wrong-pass"},
    )
    assert wrong_pw.status_code == HTTPStatus.UNAUTHORIZED
    assert_problem_code(wrong_pw.json(), "login_failed")

    # 이메일 이외 필드는 비밀번호 없이 수정 가능
    other_field = member_login.put("/me/", json={"company": "서강경제"})
    assert other_field.status_code == HTTPStatus.OK
    assert other_field.json()["email"] == "member@example.com"

    # 이메일 빈 문자열/null 삭제 시도 차단(422)
    for blank_email in ("", "   ", None):
        cleared = member_login.put(
            "/me/",
            json={"email": blank_email, "current_password": "memberpass"},
        )
        assert cleared.status_code == HTTPStatus.UNPROCESSABLE_ENTITY

    # 올바른 비밀번호로 이메일 변경 성공
    ok = member_login.put(
        "/me/",
        json={"email": "new-sec02@example.com", "current_password": "memberpass"},
    )
    assert ok.status_code == HTTPStatus.OK
    assert ok.json()["email"] == "new-sec02@example.com"

    # 이메일 변경 전 발급된 재설정 링크는 즉시 무효화된다
    confirm = member_login.post(
        "/auth/member/password-reset/confirm",
        json={"token": reset_token, "password": "brand-new-pass1"},
    )
    assert confirm.status_code == HTTPStatus.BAD_REQUEST
    assert_problem_code(confirm.json(), "invalid_or_expired_reset_token")


# ── SEC-05: CSRF Origin/Referer/Sec-Fetch-Site & 미들웨어 LIFO 순서 ──────────


@pytest.mark.parametrize(
    "headers",
    [
        {"Origin": "https://evil.example.com"},
        {"Origin": "null"},
        {"Origin": "http://[invalid"},
        {"Referer": "https://evil.example.com/attack"},
        {"Referer": "http://[invalid/path"},
        {"Sec-Fetch-Site": "cross-site"},
        {"Sec-Fetch-Site": "same-site"},
    ],
)
def test_sec05_csrf_blocks_untrusted_origins_on_unsafe_methods(
    member_login: TestClient, headers: dict[str, str]
) -> None:
    res = member_login.put("/me/", json={"company": "악성변경"}, headers=headers)
    assert res.status_code == HTTPStatus.FORBIDDEN
    assert_problem_code(res.json(), "csrf_origin_forbidden")
    assert res.headers.get("X-Request-Id")
    assert res.headers.get("X-Content-Type-Options") == "nosniff"


def test_sec05_csrf_allows_configured_origin_and_blocks_missing_headers_in_prod(
    member_login: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    allowed = member_login.put(
        "/me/",
        json={"company": "정상회사"},
        headers={"Origin": "http://localhost:3000"},
    )
    assert allowed.status_code == HTTPStatus.OK
    assert allowed.headers.get("access-control-allow-origin") == "http://localhost:3000"

    monkeypatch.setenv("APP_ENV", "prod")
    monkeypatch.setenv("JWT_SECRET", "p" * 40)
    monkeypatch.setenv("PUBLIC_SITE_URL", "https://sogangeconomics.com")
    reset_settings_cache()
    try:
        # JWT_SECRET 전환 후 새 세션 발급 (허용 출처 헤더 포함)
        relogin = member_login.post(
            "/auth/member/login",
            json={"student_id": "member001", "password": "memberpass"},
            headers={"Origin": "https://sogangeconomics.com"},
        )
        assert relogin.status_code == HTTPStatus.OK

        missing = member_login.put("/me/", json={"company": "헤더없음"})
        assert missing.status_code == HTTPStatus.FORBIDDEN
        assert_problem_code(missing.json(), "csrf_origin_forbidden")

        same_origin = member_login.put(
            "/me/",
            json={"company": "허용출처"},
            headers={"Origin": "https://sogangeconomics.com"},
        )
        assert same_origin.status_code == HTTPStatus.OK
    finally:
        reset_settings_cache()


def test_sec05_cors_and_security_headers_wrap_429_responses(
    client: TestClient,
    enable_rate_limit: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("RATE_LIMIT_LOGIN", "1/minute")
    reset_settings_cache()
    headers = {"Origin": "http://localhost:3000"}

    # OPTIONS preflight는 CORS가 처리하고 로그인 버킷을 소비하지 않는다
    preflight = client.options(
        "/auth/login",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert preflight.status_code == HTTPStatus.OK
    assert (
        preflight.headers.get("access-control-allow-origin")
        == "http://localhost:3000"
    )

    first = client.post(
        "/auth/login",
        json={"student_id": "missing", "password": "wrongpassword"},
        headers=headers,
    )
    assert first.status_code == HTTPStatus.UNAUTHORIZED

    second = client.post(
        "/auth/login",
        json={"student_id": "missing", "password": "wrongpassword"},
        headers=headers,
    )
    assert second.status_code == HTTPStatus.TOO_MANY_REQUESTS
    assert second.headers.get("access-control-allow-origin") == "http://localhost:3000"
    assert second.headers.get("X-Request-Id")
    assert second.headers.get("X-Content-Type-Options") == "nosniff"


# ── SEC-06: 동문 수첩 및 열람 요청 비활성 회원 제외 ───────────────────────────


def test_sec06_directory_and_view_requests_exclude_inactive_members(
    member_login: TestClient,
) -> None:
    suspended_id = _seed_member(
        student_id="sec06_susp",
        status="suspended",
        visibility=models.Visibility.ALL,
    )
    pending_id = _seed_member(
        student_id="sec06_pend",
        status="pending",
        visibility=models.Visibility.PRIVATE,
    )

    listed = member_login.get("/members/?limit=100")
    assert listed.status_code == HTTPStatus.OK
    ids = {item["id"] for item in listed.json()}
    assert suspended_id not in ids
    assert pending_id not in ids

    count_res = member_login.get("/members/count?q=sec06_")
    assert count_res.status_code == HTTPStatus.OK
    assert count_res.json()["count"] == 0

    assert (
        member_login.get(f"/members/{suspended_id}").status_code
        == HTTPStatus.NOT_FOUND
    )
    assert (
        member_login.post(f"/members/{pending_id}/view-requests").status_code
        == HTTPStatus.NOT_FOUND
    )


def test_sec06_suspended_requester_hidden_from_inbox_blocked_from_accept_but_revocable(
    member_login: TestClient,
) -> None:
    target_id = _seed_member(
        student_id="sec06_target",
        visibility=models.Visibility.PRIVATE,
    )
    req_pending_id = _seed_member(student_id="sec06_req_p", status="active")
    req_accepted_id = _seed_member(student_id="sec06_req_a", status="active")

    # 두 요청자 모두 활성 상태에서 보기 요청 생성
    with TestClient(app) as c_p, TestClient(app) as c_a, TestClient(app) as c_t:
        assert (
            c_p.post(
                "/auth/member/login",
                json={"student_id": "sec06_req_p", "password": "validpass123"},
            ).status_code
            == HTTPStatus.OK
        )
        pending_req = c_p.post(f"/members/{target_id}/view-requests")
        assert pending_req.status_code == HTTPStatus.CREATED
        pending_req_id = pending_req.json()["id"]

        assert (
            c_a.post(
                "/auth/member/login",
                json={"student_id": "sec06_req_a", "password": "validpass123"},
            ).status_code
            == HTTPStatus.OK
        )
        accepted_req = c_a.post(f"/members/{target_id}/view-requests")
        assert accepted_req.status_code == HTTPStatus.CREATED
        accepted_req_id = accepted_req.json()["id"]

        assert (
            c_t.post(
                "/auth/member/login",
                json={"student_id": "sec06_target", "password": "validpass123"},
            ).status_code
            == HTTPStatus.OK
        )
        # req_a는 정지 전 승인 완료
        assert (
            c_t.post(f"/me/view-requests/{accepted_req_id}/accept").status_code
            == HTTPStatus.OK
        )

        # 이후 두 요청자를 모두 정지 처리
        async def _suspend(session: AsyncSession) -> None:
            for mid in (req_pending_id, req_accepted_id):
                row = await session.get(models.Member, mid)
                assert row is not None
                row.status = "suspended"
            await session.commit()

        _run_db(_suspend)

        # 수신함에 정지된 요청자 정보가 노출되지 않는다
        inbox = c_t.get("/me/view-requests")
        assert inbox.status_code == HTTPStatus.OK
        assert inbox.json() == []

        # 정지된 요청자의 대기 요청은 승인할 수 없다
        accept_denied = c_t.post(f"/me/view-requests/{pending_req_id}/accept")
        assert accept_denied.status_code == HTTPStatus.NOT_FOUND

        # 기존 승인 권한의 철회 경로는 보존된다
        revoked = c_t.post(f"/me/view-requests/{accepted_req_id}/revoke")
        assert revoked.status_code == HTTPStatus.OK
        assert revoked.json()["status"] == "revoked"


# ── SEC-07: POST /events/ 및 DELETE /comments/{id} 세부 권한 정렬 ─────────────


def test_sec07_event_create_and_comment_delete_require_granular_permissions(
    client: TestClient,
) -> None:
    _seed_member(student_id="adm_plain", roles="admin,member")
    _seed_member(student_id="adm_events", roles="admin,admin_events,member")
    _seed_member(student_id="adm_posts", roles="admin,admin_posts,member")
    author_id = _seed_member(student_id="cmt_author", roles="member")

    async def _seed_post_and_comment(session: AsyncSession) -> int:
        post = models.Post(
            author_id=author_id,
            title="Public post",
            content="Body",
            category="notice",
            published_at=dt.datetime.now(dt.UTC),
        )
        session.add(post)
        await session.flush()
        cmt = models.Comment(
            post_id=post.id, author_id=author_id, content="Author comment"
        )
        session.add(cmt)
        await session.commit()
        await session.refresh(cmt)
        assert cmt.id is not None
        return int(cmt.id)

    comment_id = int(_run_db(_seed_post_and_comment))
    now = dt.datetime.now(dt.UTC)
    event_body = {
        "title": "권한 테스트 행사",
        "starts_at": (now + timedelta(days=1)).isoformat(),
        "ends_at": (now + timedelta(days=1, hours=2)).isoformat(),
        "location": "서강대",
        "capacity": 20,
    }

    # 일반 admin(세부 권한 없음): 행사 생성 403, 타인 댓글 삭제 403
    assert (
        client.post(
            "/auth/login",
            json={"student_id": "adm_plain", "password": "validpass123"},
        ).status_code
        == HTTPStatus.OK
    )
    ev_denied = client.post("/events/", json=event_body)
    assert ev_denied.status_code == HTTPStatus.FORBIDDEN
    assert_problem_code(ev_denied.json(), "admin_permission_required")
    assert client.delete(f"/comments/{comment_id}").status_code == HTTPStatus.FORBIDDEN

    # admin_events: 행사 생성 201
    assert (
        client.post(
            "/auth/login",
            json={"student_id": "adm_events", "password": "validpass123"},
        ).status_code
        == HTTPStatus.OK
    )
    assert client.post("/events/", json=event_body).status_code == HTTPStatus.CREATED

    # admin_posts: 타인 댓글 삭제 204
    assert (
        client.post(
            "/auth/login",
            json={"student_id": "adm_posts", "password": "validpass123"},
        ).status_code
        == HTTPStatus.OK
    )
    assert client.delete(f"/comments/{comment_id}").status_code == HTTPStatus.NO_CONTENT


# ── SEC-08: 새 비밀번호 서버 측 최소 8자 검증 ─────────────────────────────────


def test_sec08_new_passwords_require_8_chars_while_legacy_login_works(
    member_login: TestClient,
) -> None:
    assert (
        member_login.post(
            "/auth/member/activate", json={"token": "t", "password": "short7!"}
        ).status_code
        == HTTPStatus.UNPROCESSABLE_ENTITY
    )
    assert (
        member_login.post(
            "/auth/member/change-password",
            json={"current_password": "memberpass", "new_password": "short7!"},
        ).status_code
        == HTTPStatus.UNPROCESSABLE_ENTITY
    )
    assert (
        member_login.post(
            "/auth/member/password-reset/confirm",
            json={"token": "t", "password": ""},
        ).status_code
        == HTTPStatus.UNPROCESSABLE_ENTITY
    )

    # 기존 짧은 해시 계정은 여전히 로그인 가능
    _seed_member(student_id="legacy_short", password="pw1")
    login = member_login.post(
        "/auth/member/login", json={"student_id": "legacy_short", "password": "pw1"}
    )
    assert login.status_code == HTTPStatus.OK


# ── SEC-09: 비밀번호 변경·재설정 시 타 기기 세션 즉시 무효화 ──────────────────


def test_sec09_password_change_invalidates_other_device_session(
    client: TestClient,
) -> None:
    _seed_member(student_id="sec09_user", password="initialpass1")
    with TestClient(app) as device_a, TestClient(app) as device_b:
        assert (
            device_a.post(
                "/auth/member/login",
                json={"student_id": "sec09_user", "password": "initialpass1"},
            ).status_code
            == HTTPStatus.OK
        )
        assert (
            device_b.post(
                "/auth/member/login",
                json={"student_id": "sec09_user", "password": "initialpass1"},
            ).status_code
            == HTTPStatus.OK
        )
        assert device_b.get("/auth/session").status_code == HTTPStatus.OK

        changed = device_a.post(
            "/auth/member/change-password",
            json={"current_password": "initialpass1", "new_password": "rotatedpass2"},
        )
        assert changed.status_code == HTTPStatus.OK

        # 변경을 수행한 기기 A는 유지, 기기 B는 즉시 무효화
        assert device_a.get("/auth/session").status_code == HTTPStatus.OK
        assert device_b.get("/auth/session").status_code == HTTPStatus.UNAUTHORIZED
        assert device_b.get("/me/").status_code == HTTPStatus.UNAUTHORIZED


def test_sec09_stale_password_change_cannot_overwrite_concurrent_reset(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _seed_member(student_id="sec09_race", password="initialpass1")
    assert (
        client.post(
            "/auth/member/login",
            json={"student_id": "sec09_race", "password": "initialpass1"},
        ).status_code
        == HTTPStatus.OK
    )

    async def _simulate_lost_race(
        *args: object, **kwargs: object
    ) -> bool:
        return False

    monkeypatch.setattr(
        "apps.api.repositories.auth.replace_member_auth_password_if_unchanged",
        _simulate_lost_race,
    )
    res = client.post(
        "/auth/member/change-password",
        json={"current_password": "initialpass1", "new_password": "stalechange2"},
    )
    assert res.status_code == HTTPStatus.UNAUTHORIZED
    assert_problem_code(res.json(), "login_failed")


# ── SEC-10: 가입 신청 전용 레이트리밋 + 통합 로그인 버킷 + 타이밍 방어 ────────


def test_sec10_signup_rate_limit_shared_login_bucket_and_dummy_bcrypt(
    client: TestClient,
    enable_rate_limit: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("RATE_LIMIT_SIGNUP", "1/minute")
    monkeypatch.setenv("RATE_LIMIT_LOGIN", "2/minute")
    reset_settings_cache()

    first_signup = client.post(
        "/auth/member/signup",
        json={
            "student_id": "rl_signup_1",
            "email": "rl1@example.com",
            "name": "One",
            "cohort": 2024,
            "phone": "010-1111-2222",
        },
    )
    assert first_signup.status_code == HTTPStatus.CREATED
    second_signup = client.post(
        "/auth/member/signup",
        json={
            "student_id": "rl_signup_2",
            "email": "rl2@example.com",
            "name": "Two",
            "cohort": 2024,
            "phone": "010-1111-3333",
        },
    )
    assert second_signup.status_code == HTTPStatus.TOO_MANY_REQUESTS

    dummy_calls = 0
    original_dummy = auth_service.verify_dummy_password

    def _spy_dummy(pw: str) -> None:
        nonlocal dummy_calls
        dummy_calls += 1
        original_dummy(pw)

    monkeypatch.setattr(auth_service, "verify_dummy_password", _spy_dummy)

    # /auth/login 1회 + /auth/member/login 1회 → 3번째 요청은 어느 경로든 429
    assert (
        client.post(
            "/auth/login", json={"student_id": "nobody", "password": "wrongpass"}
        ).status_code
        == HTTPStatus.UNAUTHORIZED
    )
    assert (
        client.post(
            "/auth/member/login",
            json={"student_id": "nobody", "password": "wrongpass"},
        ).status_code
        == HTTPStatus.UNAUTHORIZED
    )
    assert dummy_calls == 2
    assert (
        client.post(
            "/auth/login", json={"student_id": "nobody", "password": "wrongpass"}
        ).status_code
        == HTTPStatus.TOO_MANY_REQUESTS
    )


# ── SEC-11 (API): 푸시 알림 URL 상대 경로 제한 ────────────────────────────────


def test_sec11_push_notification_url_restricts_to_relative_paths(
    admin_login: TestClient,
) -> None:
    class _FakeProvider:
        def send(self, sub: object, payload: dict[str, Any]) -> tuple[bool, int]:
            return (True, 201)

        async def send_async(
            self, sub: object, payload: dict[str, Any]
        ) -> tuple[bool, int]:
            return (True, 201)

    app.dependency_overrides[get_push_provider] = _FakeProvider
    try:
        ok = admin_login.post(
            "/notifications/admin/notifications/send",
            json={"title": "공지", "body": "내용", "url": "/events/1?ref=push"},
        )
        assert ok.status_code == HTTPStatus.ACCEPTED

        for bad_url in (
            "https://evil.example.com/phish",
            "//evil.example.com/phish",
            "/\\evil.example.com",
            "javascript:alert(1)",
            "events/1",
        ):
            bad = admin_login.post(
                "/notifications/admin/notifications/send",
                json={"title": "공지", "body": "내용", "url": bad_url},
            )
            assert bad.status_code == HTTPStatus.UNPROCESSABLE_ENTITY, bad_url
    finally:
        app.dependency_overrides.pop(get_push_provider, None)


# ── UX-08 (API): 종료된 행사 회원 RSVP 차단 ───────────────────────────────────


def test_ux08_ended_event_blocks_member_rsvp_but_allows_admin_override(
    admin_login: TestClient,
) -> None:
    member_id = _seed_member(student_id="rsvp_ended_member")
    now = dt.datetime.now(dt.UTC)
    created = admin_login.post(
        "/events/",
        json={
            "title": "이미 종료된 행사",
            "starts_at": (now - timedelta(hours=3)).isoformat(),
            "ends_at": (now - timedelta(hours=1)).isoformat(),
            "location": "마태오관",
            "capacity": 30,
        },
    )
    assert created.status_code == HTTPStatus.CREATED
    event_id = created.json()["id"]

    # 관리자는 사후 참석 기록 가능
    admin_rsvp = admin_login.post(
        f"/admin/events/{event_id}/rsvps/{member_id}",
        json={"status": "going"},
    )
    assert admin_rsvp.status_code == HTTPStatus.CREATED

    # 일반 회원은 두 RSVP 경로 모두 409 event_already_ended
    with TestClient(app) as member_client:
        assert (
            member_client.post(
                "/auth/member/login",
                json={"student_id": "rsvp_ended_member", "password": "validpass123"},
            ).status_code
            == HTTPStatus.OK
        )
        r1 = member_client.post(f"/events/{event_id}/rsvp", json={"status": "cancel"})
        assert r1.status_code == HTTPStatus.CONFLICT
        assert_problem_code(r1.json(), "event_already_ended")

        r2 = member_client.post(
            "/rsvps/", json={"event_id": event_id, "status": "going"}
        )
        assert r2.status_code == HTTPStatus.CONFLICT
        assert_problem_code(r2.json(), "event_already_ended")

    # DB 상태도 관리자 설정 그대로 유지됨을 확인
    async def _check_status(session: AsyncSession) -> models.RSVPStatus:
        row = (
            await session.execute(
                select(models.RSVP).where(
                    models.RSVP.event_id == event_id,
                    models.RSVP.member_id == member_id,
                )
            )
        ).scalar_one()
        return row.status

    assert _run_db(_check_status) == models.RSVPStatus.GOING


def test_ux08_waitlist_cancel_does_not_overfill_capacity_and_going_cancel_promotes(
    admin_login: TestClient,
) -> None:
    m1 = _seed_member(student_id="wl_m1")
    m2 = _seed_member(student_id="wl_m2")
    m3 = _seed_member(student_id="wl_m3")
    now = dt.datetime.now(dt.UTC)
    ev = admin_login.post(
        "/events/",
        json={
            "title": "정원 1명 행사",
            "starts_at": (now + timedelta(days=1)).isoformat(),
            "ends_at": (now + timedelta(days=1, hours=2)).isoformat(),
            "location": "소강의실",
            "capacity": 1,
        },
    )
    assert ev.status_code == HTTPStatus.CREATED
    event_id = ev.json()["id"]

    # m1 going, m2/m3 waitlist
    assert (
        admin_login.post(
            f"/admin/events/{event_id}/rsvps/{m1}", json={"status": "going"}
        ).json()["status"]
        == "going"
    )
    assert (
        admin_login.post(
            f"/admin/events/{event_id}/rsvps/{m2}", json={"status": "going"}
        ).json()["status"]
        == "waitlist"
    )
    assert (
        admin_login.post(
            f"/admin/events/{event_id}/rsvps/{m3}", json={"status": "going"}
        ).json()["status"]
        == "waitlist"
    )

    # 대기자인 m2가 취소해도 m3가 정원 초과로 승급되면 안 된다
    assert (
        admin_login.post(
            f"/admin/events/{event_id}/rsvps/{m2}", json={"status": "cancel"}
        ).status_code
        == HTTPStatus.CREATED
    )
    assert (
        admin_login.get(f"/admin/events/{event_id}/rsvps/{m3}").json()["status"]
        == "waitlist"
    )

    # 실제 참석자 m1이 취소하면 대기자 m3가 going으로 승급된다
    assert (
        admin_login.post(
            f"/admin/events/{event_id}/rsvps/{m1}", json={"status": "cancel"}
        ).status_code
        == HTTPStatus.CREATED
    )
    assert (
        admin_login.get(f"/admin/events/{event_id}/rsvps/{m3}").json()["status"]
        == "going"
    )


def test_ux08_concurrent_member_and_admin_rsvp_for_last_seat_respects_capacity(
    admin_login: TestClient,
) -> None:
    m1 = _seed_member(student_id="race_rsvp_1")
    m2 = _seed_member(student_id="race_rsvp_2")
    now = dt.datetime.now(dt.UTC)
    ev = admin_login.post(
        "/events/",
        json={
            "title": "동시 마지막 자리 행사",
            "starts_at": (now + timedelta(days=1)).isoformat(),
            "ends_at": (now + timedelta(days=1, hours=2)).isoformat(),
            "location": "소강의실",
            "capacity": 1,
        },
    )
    assert ev.status_code == HTTPStatus.CREATED
    event_id = int(ev.json()["id"])

    override = app.dependency_overrides[get_db]

    async def _race() -> list[str]:
        async def _call(member_id: int, *, allow_ended: bool) -> str:
            async for session in override():
                rsvp = await events_service.upsert_rsvp_status(
                    session,
                    event_id=event_id,
                    member_id=member_id,
                    status="going",
                    allow_ended=allow_ended,
                )
                return str(rsvp.status.value)
            raise RuntimeError("db session missing")

        return list(
            await asyncio.gather(
                _call(m1, allow_ended=False),
                _call(m2, allow_ended=True),
            )
        )

    statuses = sorted(asyncio.run(_race()))
    assert statuses == ["going", "waitlist"]
