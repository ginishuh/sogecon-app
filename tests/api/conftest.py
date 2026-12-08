from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncGenerator, Callable, Generator
from datetime import UTC, datetime
from http import HTTPStatus
from pathlib import Path
from typing import cast

import httpx
import pytest
from bcrypt import gensalt, hashpw  # 테스트 전용(최상위 임포트)
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from starlette.types import ASGIApp

from apps.api import models, models_directory_view
from apps.api.config import reset_settings_cache
from apps.api.db import get_db
from apps.api.main import app
from apps.api.routers.admin_signup_requests import limiter_signup
from apps.api.routers.members import (
    limiter_view_request,
    limiter_view_request_member,
)
from apps.api.routers.notifications import limiter_notifications
from apps.api.routers.profile import limiter_ip as limiter_avatar_ip
from apps.api.routers.profile import limiter_member as limiter_avatar_member
from apps.api.routers.support import limiter as limiter_support
from apps.api.routers.support import reset_cooldown_cache_for_tests
from apps.api.routers.uploads import limiter_ip as limiter_upload_ip
from apps.api.routers.uploads import limiter_member as limiter_upload_member
from apps.api.services.auth_service import limiter_login


@pytest.fixture()
def enable_rate_limit(monkeypatch: pytest.MonkeyPatch) -> Generator[None]:
    """레이트리밋 동작 검증용: APP_ENV=test 스킵을 잠시 해제한다."""
    monkeypatch.setenv("APP_ENV", "dev")
    reset_settings_cache()
    try:
        yield
    finally:
        reset_settings_cache()


@pytest.fixture(autouse=True)
def isolate_smtp_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> Generator[None]:
    """테스트가 로컬 SMTP 시크릿을 읽거나 실제 메일을 보내지 않게 한다."""
    monkeypatch.setenv("SMTP_USERNAME", "")
    monkeypatch.setenv("SMTP_PASSWORD", "")
    monkeypatch.setenv("SMTP_FROM_EMAIL", "")
    reset_settings_cache()
    try:
        yield
    finally:
        reset_settings_cache()


@pytest.fixture(autouse=True)
def reset_rate_limiters() -> Generator[None]:
    """테스트 간 레이트리밋 카운터 누적을 방지한다."""
    reset_cooldown_cache_for_tests()
    limiters = [
        getattr(app.state, "limiter", None),
        limiter_login,
        limiter_notifications,
        limiter_signup,
        limiter_view_request,
        limiter_view_request_member,
        limiter_support,
        limiter_upload_ip,
        limiter_upload_member,
        limiter_avatar_ip,
        limiter_avatar_member,
    ]
    for limiter in limiters:
        if limiter is not None:
            limiter.reset()
    yield
    for limiter in limiters:
        if limiter is not None:
            limiter.reset()


@pytest.fixture()
def client(tmp_path: Path) -> Generator[TestClient]:
    # 테스트 DB: PostgreSQL만 허용. 기본은 로컬 5434(appdb_test)
    test_db = os.environ.get("TEST_DB", "pg").lower()
    if test_db != "pg":
        raise RuntimeError("Tests require PostgreSQL. Set TEST_DB=pg.")

    candidate = os.environ.get("TEST_DB_URL") or os.environ.get("DATABASE_URL")
    if not candidate:
        candidate = "postgresql+psycopg://app:devpass@localhost:5434/appdb_test"

    if not candidate.lower().startswith("postgresql+psycopg://"):
        raise RuntimeError("TEST_DB_URL/DATABASE_URL must be postgresql+psycopg:// ...")

    url = make_url(candidate)
    db_name = (url.database or "").lower()
    if "test" not in db_name and os.environ.get("TEST_DB_FORCE") != "1":
        msg = (
            "Refusing to run tests on non-test database. "
            "Use TEST_DB_URL pointing to a dedicated DB (name contains 'test') "
            "or set TEST_DB_FORCE=1."
        )
        raise RuntimeError(msg)
    engine_url = candidate

    # Async 엔진 및 세션 팩토리
    async_engine = create_async_engine(engine_url, pool_pre_ping=True)
    TestingAsyncSessionLocal = async_sessionmaker(
        bind=async_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )

    # 동기 엔진으로 테이블 생성 (metadata.create_all은 동기만 지원)
    sync_engine = create_engine(engine_url)
    # models.Base.metadata에는 PostgreSQL GIN trigram catalog 계약도 표현되어
    # 있으므로, fixture가 create_all()을 사용하더라도 연산자 클래스를 먼저
    # 준비한다. 실제 migration gate는 별도로 빈 DB upgrade를 검증한다.
    with sync_engine.begin() as connection:
        connection.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
    # PostgreSQL ENUM 타입은 create_all 과정에서 누락될 수 있어 선행 생성합니다.
    models.Member.__table__.c.visibility.type.create(
        bind=sync_engine, checkfirst=True
    )
    models.RSVP.__table__.c.status.type.create(bind=sync_engine, checkfirst=True)
    if (
        models_directory_view.DirectoryViewRequest.metadata
        is not models.Base.metadata
    ):
        raise RuntimeError("directory view request model is not on Base.metadata")
    models.Base.metadata.create_all(bind=sync_engine)

    async def override_get_db() -> AsyncGenerator[AsyncSession]:
        async with TestingAsyncSessionLocal() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c

    # cleanup
    app.dependency_overrides.pop(get_db, None)
    models.Base.metadata.drop_all(bind=sync_engine)
    models.RSVP.__table__.c.status.type.drop(bind=sync_engine, checkfirst=True)
    models.Member.__table__.c.visibility.type.drop(bind=sync_engine, checkfirst=True)
    sync_engine.dispose()
    asyncio.run(async_engine.dispose())


async def _seed_admin(session: AsyncSession) -> None:
    """관리자 계정 시드 (Member + MemberAuth 기반)."""
    pwd = hashpw(b"__seed__", gensalt()).decode()

    stmt = select(models.Member).where(models.Member.student_id == "__seed__admin")
    result = await session.execute(stmt)
    member = result.scalars().first()
    if member is None:
        member = models.Member(
            student_id="__seed__admin",
            email="admin@test.example.com",
            name="Admin",
            cohort=1,
            major=None,
            roles=(
                "super_admin,admin,member,"
                "admin_roles,admin_posts,admin_events,"
                "admin_hero,admin_notifications,admin_signup,"
                "admin_profile,admin_support"
            ),
            status="active",
            visibility=models.Visibility.ALL,
            directory_consent_at=datetime.now(UTC),
            directory_choice_at=datetime.now(UTC),
        )
        session.add(member)
        await session.flush()
    else:
        setattr(member, "status", "active")

    auth_stmt = select(models.MemberAuth).where(
        models.MemberAuth.student_id == "__seed__admin"
    )
    auth_result = await session.execute(auth_stmt)
    auth_row = auth_result.scalars().first()
    if auth_row is None:
        session.add(
            models.MemberAuth(
                member_id=member.id,
                student_id="__seed__admin",
                password_hash=pwd,
            )
        )
    else:
        setattr(auth_row, "member_id", member.id)
        setattr(auth_row, "password_hash", pwd)

    await session.commit()


async def _seed_member(session: AsyncSession) -> None:
    """멤버 계정 시드"""
    # create member if not exists
    stmt = select(models.Member).where(models.Member.student_id == "member001")
    result = await session.execute(stmt)
    m = result.scalars().first()
    if m is None:
        m = models.Member(
            student_id="member001",
            email="member@example.com",
            name="Member",
            cohort=1,
            major=None,
            roles="member",
            visibility=models.Visibility.ALL,
            directory_consent_at=datetime.now(UTC),
            directory_choice_at=datetime.now(UTC),
        )
        session.add(m)
        await session.commit()
        await session.refresh(m)
    pwd = hashpw(b"memberpass", gensalt()).decode()
    stmt = select(models.MemberAuth).where(
        models.MemberAuth.student_id == m.student_id
    )
    result = await session.execute(stmt)
    auth_row = result.scalars().first()
    if auth_row is None:
        session.add(
            models.MemberAuth(
                member_id=m.id, student_id=m.student_id, password_hash=pwd
            )
        )
        await session.commit()


@pytest.fixture()
def admin_login(client: TestClient) -> TestClient:
    """관리자 계정 시드 후 로그인한 클라이언트를 반환."""
    # 기존 세션에서 바로 시도
    res = client.post(
        "/auth/login", json={"student_id": "__seed__admin", "password": "__seed__"}
    )
    if res.status_code == HTTPStatus.OK:
        return client

    # 세션 팩토리로 직접 시드
    override = app.dependency_overrides.get(get_db)
    if override is None:
        raise RuntimeError("get_db override not found for admin seeding")

    async def _run_seed() -> None:
        async for session in override():
            await _seed_admin(session)
            break

    asyncio.run(_run_seed())

    client.post(
        "/auth/login", json={"student_id": "__seed__admin", "password": "__seed__"}
    )
    return client


@pytest.fixture()
def admin_hero_login(admin_login: TestClient) -> TestClient:
    """게시물 권한 없이 hero와 게시물 preview만 가진 제한 관리자."""
    override = app.dependency_overrides.get(get_db)
    if override is None:
        raise RuntimeError("get_db override not found for admin hero seeding")

    async def _restrict_roles() -> None:
        async for session in override():
            stmt = select(models.Member).where(
                models.Member.student_id == "__seed__admin"
            )
            member = (await session.execute(stmt)).scalar_one()
            member.roles = "member,admin,admin_hero"
            await session.commit()
            break

    asyncio.run(_restrict_roles())
    return admin_login


@pytest.fixture()
def set_seed_admin_roles(client: TestClient) -> Callable[[str], None]:
    """시드 관리자 역할을 바꾸어 역할 경계 테스트를 준비한다."""
    def _set_roles(roles: str) -> None:
        override = app.dependency_overrides.get(get_db)
        if override is None:
            raise RuntimeError("get_db override not found for role setup")

        async def _update_roles() -> None:
            async for session in override():
                stmt = select(models.Member).where(
                    models.Member.student_id == "__seed__admin"
                )
                member = (await session.execute(stmt)).scalar_one()
                member.roles = roles
                await session.commit()
                break

        asyncio.run(_update_roles())

    return _set_roles


@pytest.fixture()
def member_login(client: TestClient) -> TestClient:
    """일반 멤버 계정 시드 후 로그인한 클라이언트를 반환."""
    # 시도: 기존 세션으로 바로 로그인
    rc = client.post(
        "/auth/member/login",
        json={"student_id": "member001", "password": "memberpass"},
    )
    if rc.status_code == HTTPStatus.OK:
        return client

    # 시드: Member + MemberAuth
    override = app.dependency_overrides.get(get_db)
    if override is None:
        raise RuntimeError("get_db override not found for member seeding")

    async def _run_seed() -> None:
        async for session in override():
            await _seed_member(session)
            break

    asyncio.run(_run_seed())

    client.post(
        "/auth/member/login",
        json={"student_id": "member001", "password": "memberpass"},
    )
    return client


def _get_test_db_url() -> str:
    """테스트 DB URL 반환 (공통 로직)"""
    test_db = os.environ.get("TEST_DB", "pg").lower()
    if test_db != "pg":
        raise RuntimeError("Tests require PostgreSQL. Set TEST_DB=pg.")

    candidate = os.environ.get("TEST_DB_URL") or os.environ.get("DATABASE_URL")
    if not candidate:
        candidate = "postgresql+psycopg://app:devpass@localhost:5434/appdb_test"

    if not candidate.lower().startswith("postgresql+psycopg://"):
        raise RuntimeError("TEST_DB_URL/DATABASE_URL must be postgresql+psycopg://")

    url = make_url(candidate)
    db_name = (url.database or "").lower()
    if "test" not in db_name and os.environ.get("TEST_DB_FORCE") != "1":
        msg = (
            "Refusing to run tests on non-test database. "
            "Use TEST_DB_URL pointing to a dedicated DB (name contains 'test') "
            "or set TEST_DB_FORCE=1."
        )
        raise RuntimeError(msg)
    return candidate


@pytest.fixture()
async def async_client(
    tmp_path: Path,
) -> AsyncGenerator[httpx.AsyncClient]:
    """
    async 테스트용 httpx.AsyncClient fixture.
    lifespan 이벤트와 async 의존성 주입 경로를 제대로 검증합니다.
    """
    engine_url = _get_test_db_url()

    async_engine = create_async_engine(engine_url, pool_pre_ping=True)
    TestingAsyncSessionLocal = async_sessionmaker(
        bind=async_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
    )

    sync_engine = create_engine(engine_url)
    with sync_engine.begin() as connection:
        connection.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
    models.Base.metadata.create_all(bind=sync_engine)

    async def override_get_db() -> AsyncGenerator[AsyncSession]:
        async with TestingAsyncSessionLocal() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db

    transport = httpx.ASGITransport(app=cast(ASGIApp, app))
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver"
    ) as ac:
        yield ac

    app.dependency_overrides.pop(get_db, None)
    models.Base.metadata.drop_all(bind=sync_engine)
    sync_engine.dispose()
    await async_engine.dispose()
