from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import cast

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import models, schemas
from ..errors import ConflictError
from ..repositories import events as events_repo
from ..repositories import members as members_repo
from ..repositories import rsvps as rsvps_repo


async def list_events(
    db: AsyncSession, *, limit: int, offset: int
) -> Sequence[models.Event]:
    return await events_repo.list_events(db, limit=limit, offset=offset)


async def get_event(db: AsyncSession, event_id: int) -> models.Event:
    return await events_repo.get_event(db, event_id)


async def create_event(db: AsyncSession, payload: schemas.EventCreate) -> models.Event:
    return await events_repo.create_event(db, payload)


async def list_events_with_total(
    db: AsyncSession, *, limit: int, offset: int
) -> tuple[Sequence[models.Event], int]:
    return await events_repo.list_events_with_total(db, limit=limit, offset=offset)


async def list_admin_events_with_total(
    db: AsyncSession,
    *,
    limit: int,
    offset: int,
    filters: schemas.AdminEventListFilters | None = None,
) -> tuple[Sequence[tuple[models.Event, int, int, int]], int]:
    """관리자 행사 목록(필터/검색/참여 집계 포함)."""
    return await events_repo.list_admin_events_with_total(
        db,
        limit=limit,
        offset=offset,
        filters=filters,
    )


async def update_event(
    db: AsyncSession, event_id: int, payload: schemas.EventUpdate
) -> models.Event:
    return await events_repo.update_event(db, event_id, payload)


async def delete_event(db: AsyncSession, event_id: int) -> int:
    return await events_repo.delete_event(db, event_id)


async def _promote_waitlist_candidate(
    db: AsyncSession, event_id: int, *, commit: bool = True
) -> None:
    """대기열 최상위 1인을 going으로 승급(경합 완화 포함)."""
    # SAVEPOINT 사용 (async version)
    async with db.begin_nested():
        stmt = (
            select(models.RSVP)
            .where(
                models.RSVP.event_id == event_id,
                models.RSVP.status == models.RSVPStatus.WAITLIST,
            )
            .order_by(models.RSVP.created_at.asc())
            .with_for_update(skip_locked=True)
            .limit(1)
        )
        result = await db.execute(stmt)
        candidate = result.scalars().first()

        if candidate is not None:
            setattr(candidate, "status", models.RSVPStatus.GOING)

    if candidate is not None and commit:
        await db.commit()
        await db.refresh(candidate)


async def normalize_rsvp_status_for_capacity(
    db: AsyncSession,
    *,
    event_id: int,
    capacity: int,
    requested: schemas.RSVPLiteral,
    existing: models.RSVP | None,
) -> models.RSVPStatus:
    """capacity v1: `going` 요청 시 정원이 가득 찼다면 `waitlist`로 강제."""
    if requested != "going":
        return models.RSVPStatus(requested)

    count_stmt = select(func.count(models.RSVP.member_id)).where(
        models.RSVP.event_id == event_id,
        models.RSVP.status == models.RSVPStatus.GOING,
    )
    result = await db.execute(count_stmt)
    going_count = int(result.scalar_one())
    # 업데이트 시 본인 카운트는 제외하여 재요청으로 인한 부당한 대기열 강등을 방지
    effective = going_count
    if existing is not None:
        current: models.RSVPStatus = cast(models.RSVPStatus, existing.status)
        if current == models.RSVPStatus.GOING:
            effective -= 1
    if effective >= capacity:
        return models.RSVPStatus.WAITLIST
    return models.RSVPStatus.GOING


def ensure_event_open_for_rsvp(event_obj: models.Event) -> None:
    """종료된 행사는 일반 회원의 RSVP 생성·변경을 차단한다."""
    ends_at = cast(datetime, event_obj.ends_at)
    if ends_at.tzinfo is None:
        ends_at = ends_at.replace(tzinfo=UTC)
    if ends_at <= datetime.now(UTC):
        raise ConflictError(
            code="event_already_ended",
            detail="종료된 행사에는 참여 신청이나 변경을 할 수 없습니다.",
        )


async def upsert_rsvp_status(
    db: AsyncSession,
    *,
    event_id: int,
    member_id: int,
    status: schemas.RSVPLiteral,
    allow_ended: bool = False,
) -> models.RSVP:
    """RSVP 상태를 생성/갱신.

    - 회원/이벤트 존재 여부 확인 후 생성 또는 상태 갱신.
    - allow_ended=False(기본, 회원 경로)면 종료된 행사의 RSVP 변경을 409로 차단.
    - capacity v1: `going` 요청 시 정원이 가득 찼다면 `waitlist`로 강제.
    """
    # 회원·관리자 모두 행사 행을 잠가 정원 계산·종료 판정·대기자 승급 경합을 직렬화한다.
    event_obj = await events_repo.get_event_for_update(db, event_id)
    if not allow_ended:
        ensure_event_open_for_rsvp(event_obj)
    _ = await members_repo.get_member(db, member_id)

    rsvp = await db.get(models.RSVP, (member_id, event_id))
    cap_int = cast(int, event_obj.capacity)
    if rsvp is None:
        final_status = await normalize_rsvp_status_for_capacity(
            db,
            event_id=event_id,
            capacity=cap_int,
            requested=status,
            existing=None,
        )
        rsvp = await rsvps_repo.create_rsvp(
            db,
            member_id=member_id,
            event_id=event_id,
            status=final_status.value,
        )
    else:
        # 타입체커 호환을 위해 setattr 사용
        was_going = cast(models.RSVPStatus, rsvp.status) == models.RSVPStatus.GOING
        new_status = await normalize_rsvp_status_for_capacity(
            db,
            event_id=event_id,
            capacity=cap_int,
            requested=status,
            existing=rsvp,
        )
        setattr(rsvp, "status", new_status)
        await db.flush()
        # RSVP v2: 실제 going 자리가 해제된 경우에만 같은 행사 잠금·트랜잭션에서 승급
        if was_going and new_status == models.RSVPStatus.CANCEL:
            await _promote_waitlist_candidate(db, event_id, commit=False)
        await db.commit()
        await db.refresh(rsvp)
    return rsvp


async def get_member_rsvp(
    db: AsyncSession,
    *,
    event_id: int,
    member_id: int,
) -> models.RSVP:
    """관리자 운영 경로에서 특정 회원의 RSVP를 조회한다."""
    return await rsvps_repo.get_rsvp(db, member_id, event_id)
