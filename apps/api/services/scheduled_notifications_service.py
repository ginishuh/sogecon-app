"""예약 알림 발송 서비스 — D-3/D-1 이벤트 자동 알림."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta, timezone
from typing import TYPE_CHECKING, Literal, cast

from requests.exceptions import RequestException
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Event, PushSubscription, ScheduledNotificationLog
from ..repositories import notification_preferences as pref_repo
from ..repositories import notifications as subs_repo
from ..repositories import scheduled_notifications as scheduled_repo
from .notifications_service import PushProvider, SendResult
from .scheduled_delivery_service import DeliveryBatchConfig, send_batch_chunk

if TYPE_CHECKING:
    from collections.abc import Sequence

logger = logging.getLogger(__name__)

KST = timezone(timedelta(hours=9))

DType = Literal["d-3", "d-1"]
SCHEDULED_LOG_STALE_AFTER = timedelta(minutes=15)


@dataclass
class BatchConfig:
    """발송 배치 설정."""

    batch_size: int = 50
    batch_delay_seconds: float = 1.0
    max_retries: int = 3
    scheduled_log_id: int | None = None


async def find_events_due_for_notification(
    db: AsyncSession,
    *,
    target_date: date | None = None,
) -> dict[DType, list[Event]]:
    """D-3/D-1에 해당하는 이벤트 조회."""
    today = target_date or datetime.now(KST).date()
    d3_date = today + timedelta(days=3)
    d1_date = today + timedelta(days=1)

    result: dict[DType, list[Event]] = {"d-3": [], "d-1": []}

    # D-3 이벤트 (3일 후 시작)
    d3_start = datetime.combine(d3_date, datetime.min.time(), tzinfo=KST)
    d3_end = d3_start + timedelta(days=1)
    stmt_d3 = select(Event).where(Event.starts_at >= d3_start, Event.starts_at < d3_end)
    events_d3 = (await db.execute(stmt_d3)).scalars().all()
    result["d-3"] = list(events_d3)

    # D-1 이벤트 (1일 후 시작)
    d1_start = datetime.combine(d1_date, datetime.min.time(), tzinfo=KST)
    d1_end = d1_start + timedelta(days=1)
    stmt_d1 = select(Event).where(Event.starts_at >= d1_start, Event.starts_at < d1_end)
    events_d1 = (await db.execute(stmt_d1)).scalars().all()
    result["d-1"] = list(events_d1)

    return result


async def is_already_sent(
    db: AsyncSession,
    *,
    event_id: int,
    d_type: DType,
) -> bool:
    """중복 발송 여부 확인."""
    stmt = select(ScheduledNotificationLog).where(
        ScheduledNotificationLog.event_id == event_id,
        ScheduledNotificationLog.d_type == d_type,
        ScheduledNotificationLog.status.in_(["completed", "in_progress"]),
    )
    result = await db.execute(stmt)
    return result.scalars().first() is not None


async def get_eligible_subscriptions(
    db: AsyncSession,
    *,
    topic: str = "event",
) -> Sequence[PushSubscription]:
    """토픽 기준으로 알림 수신 가능한 구독 목록 반환.

    로직:
    1. 활성 구독(revoked_at IS NULL) 조회
    2. member_id가 있는 경우, 해당 회원이 topic을 opt-out 했으면 제외
    3. member_id가 없는 경우(익명 구독), 기본 포함
    """
    all_subs = await subs_repo.list_active_subscriptions(db)
    opted_out = await pref_repo.get_opted_out_member_ids(db, topic=topic)

    eligible: list[PushSubscription] = []
    for sub in all_subs:
        member_id = getattr(sub, "member_id", None)
        if member_id is not None and member_id in opted_out:
            continue
        eligible.append(sub)

    return eligible


async def send_batch_notifications(
    db: AsyncSession,
    provider: PushProvider,
    *,
    subscriptions: Sequence[PushSubscription],
    payload: dict[str, str],
    config: BatchConfig | None = None,
) -> SendResult:
    """배치 단위로 알림 발송 (레이트리밋 준수).

    예약 발송은 구독별 claim을 외부 호출 전에 커밋한다. 외부 호출 뒤
    프로세스가 중단되어 결과가 불확실해져도 다음 실행에서 해당 endpoint를
    다시 보내지 않도록 하는 at-most-once 경계다.
    """
    cfg = config or BatchConfig()
    accepted = 0
    failed = 0
    scheduled_log_id = cfg.scheduled_log_id

    subs_list = list(subscriptions)
    if scheduled_log_id is not None:
        await scheduled_repo.ensure_deliveries(
            db,
            scheduled_log_id=scheduled_log_id,
            endpoint_hashes=[cast(str, sub.endpoint_hash) for sub in subs_list],
        )

    for i in range(0, len(subs_list), cfg.batch_size):
        batch = subs_list[i : i + cfg.batch_size]
        chunk_accepted, chunk_failed = await send_batch_chunk(
            db,
            provider,
            batch,
            payload,
            DeliveryBatchConfig(
                max_retries=cfg.max_retries,
                scheduled_log_id=scheduled_log_id,
            ),
        )
        accepted += chunk_accepted
        failed += chunk_failed

        # 배치 간 딜레이 (레이트리밋 준수)
        if i + cfg.batch_size < len(subs_list):
            await asyncio.sleep(cfg.batch_delay_seconds)

    if scheduled_log_id is not None:
        counts = await scheduled_repo.get_delivery_counts(
            db, scheduled_log_id=scheduled_log_id
        )
        return SendResult(accepted=counts.accepted, failed=counts.failed)
    return SendResult(accepted=accepted, failed=failed)


async def create_notification_log(
    db: AsyncSession,
    *,
    event_id: int,
    d_type: DType,
    scheduled_at: datetime,
) -> ScheduledNotificationLog | None:
    """발송 로그 생성 (중복 방지용).

    신규 INSERT. 이미 completed/in_progress면 None.
    failed 행은 재시도 가능하도록 pending으로 회수한다.
    """
    stmt = (
        pg_insert(ScheduledNotificationLog)
        .values(
            event_id=event_id,
            d_type=d_type,
            scheduled_at=scheduled_at,
            status="pending",
            accepted_count=0,
            failed_count=0,
        )
        .on_conflict_do_update(
            index_elements=["event_id", "d_type"],
            set_={
                "status": "pending",
                "scheduled_at": scheduled_at,
                "accepted_count": 0,
                "failed_count": 0,
                "sent_at": None,
                "updated_at": func.now(),
            },
            where=(ScheduledNotificationLog.status == "failed"),
        )
        .returning(ScheduledNotificationLog)
    )
    result = await db.execute(stmt)
    row = result.scalars().first()
    await db.commit()
    if row is not None:
        # ON CONFLICT UPDATE 시 identity map에 남은 이전 status를 갱신
        await db.refresh(row)
    return row


async def update_notification_log(
    db: AsyncSession,
    log_id: int,
    *,
    status: str,
    accepted_count: int = 0,
    failed_count: int = 0,
) -> None:
    """발송 로그 상태 업데이트."""
    log = await db.get(ScheduledNotificationLog, log_id)
    if log:
        # setattr 사용: SQLAlchemy Column 타입과 pyright strict 모드 호환성
        setattr(log, "status", status)
        setattr(log, "accepted_count", accepted_count)
        setattr(log, "failed_count", failed_count)
        if status == "completed":
            setattr(log, "sent_at", func.now())
        setattr(log, "updated_at", func.now())
        await db.commit()


async def _finalize_failed_notification(
    db: AsyncSession,
    *,
    log_id: int,
    fallback_failed: int,
) -> scheduled_repo.DeliveryCounts:
    """실패 세션을 rollback한 뒤 예약 로그를 실패로 마감한다."""
    await db.rollback()
    try:
        return await scheduled_repo.mark_log_failed(
            db,
            log_id=log_id,
            fallback_failed=fallback_failed,
        )
    except SQLAlchemyError:
        # 원래 예외를 가리지 않으면서, 다음 스케줄 실행의 stale 회수에
        # 맡길 수 있도록 세션을 다시 깨끗한 상태로 돌린다.
        await db.rollback()
        logger.exception("예약 발송 실패 로그 마감도 실패: log_id=%s", log_id)
        return scheduled_repo.DeliveryCounts(accepted=0, failed=max(fallback_failed, 0))


async def list_scheduled_logs(
    db: AsyncSession,
    *,
    limit: int = 50,
) -> Sequence[ScheduledNotificationLog]:
    """예약 발송 로그 목록 조회."""
    stmt = (
        select(ScheduledNotificationLog)
        .order_by(ScheduledNotificationLog.scheduled_at.desc())
        .limit(min(max(limit, 1), 200))
    )
    result = await db.execute(stmt)
    return result.scalars().all()


@dataclass
class ProcessResult:
    """이벤트 처리 결과."""

    event_id: int
    d_type: DType
    skipped: bool  # 중복 발송으로 스킵됨
    accepted: int
    failed: int


async def process_single_event(
    db: AsyncSession,
    provider: PushProvider,
    event: Event,
    d_type: DType,
) -> ProcessResult:
    """단일 이벤트 알림 처리 (스케줄러/수동 트리거 공용)."""
    event_id = cast(int, event.id)
    event_title = cast(str, event.title)
    raw_location = cast("str | None", event.location)
    event_location = raw_location if raw_location else ""

    await scheduled_repo.reclaim_stale_log(
        db,
        event_id=event_id,
        d_type=d_type,
        cutoff=datetime.now(UTC) - SCHEDULED_LOG_STALE_AFTER,
    )

    # 중복 발송 확인
    if await is_already_sent(db, event_id=event_id, d_type=d_type):
        logger.info(f"이미 발송됨: event_id={event_id}, d_type={d_type}")
        return ProcessResult(
            event_id=event_id, d_type=d_type, skipped=True, accepted=0, failed=0
        )

    # 발송 로그 생성 (in_progress 상태)
    # 신규 삽입 또는 failed stale 행 회수. pending/in_progress 충돌은 None이다.
    log = await create_notification_log(
        db,
        event_id=event_id,
        d_type=d_type,
        scheduled_at=datetime.now(KST),
    )
    if log is None:
        logger.info(f"다른 워커가 처리 중: event_id={event_id}, d_type={d_type}")
        return ProcessResult(
            event_id=event_id, d_type=d_type, skipped=True, accepted=0, failed=0
        )
    log_id = cast(int, log.id)
    subs: Sequence[PushSubscription] = []

    try:
        await update_notification_log(db, log_id, status="in_progress")

        # 대상 구독자 조회
        subs = await get_eligible_subscriptions(db, topic="event")

        if not subs:
            logger.info(f"발송 대상 없음: event_id={event_id}")
            await scheduled_repo.ensure_deliveries(
                db,
                scheduled_log_id=log_id,
                endpoint_hashes=[],
            )
            counts = await scheduled_repo.get_delivery_counts(
                db, scheduled_log_id=log_id
            )
            result = SendResult(accepted=counts.accepted, failed=counts.failed)
        else:
            # 알림 페이로드 생성
            days_label = "3일" if d_type == "d-3" else "1일"
            payload = {
                "title": f"[행사 알림] {event_title}",
                "body": f"{days_label} 후 행사가 있습니다. {event_location}",
                "url": f"/events/{event_id}",
            }

            # 예약 delivery claim은 외부 호출 전에 영속화된다. DB/provider 예외가
            # 나도 아래 실패 마감 경로에서 in_progress를 unknown으로 고정한다.
            result = await send_batch_notifications(
                db,
                provider,
                subscriptions=subs,
                payload=payload,
                config=BatchConfig(scheduled_log_id=log_id),
            )
    except asyncio.CancelledError:
        logger.exception("예약 발송 실패: event_id=%s, d_type=%s", event_id, d_type)
        await asyncio.shield(
            _finalize_failed_notification(db, log_id=log_id, fallback_failed=len(subs))
        )
        raise
    except (
        RuntimeError,
        TypeError,
        ValueError,
        OSError,
        RequestException,
        SQLAlchemyError,
    ):
        logger.exception("예약 발송 실패: event_id=%s, d_type=%s", event_id, d_type)
        counts = await _finalize_failed_notification(
            db, log_id=log_id, fallback_failed=len(subs)
        )
        return ProcessResult(
            event_id=event_id,
            d_type=d_type,
            skipped=False,
            accepted=counts.accepted,
            failed=counts.failed,
        )

    final_status = "failed" if result.failed else "completed"
    try:
        await update_notification_log(
            db,
            log_id,
            status=final_status,
            accepted_count=result.accepted,
            failed_count=result.failed,
        )
    except SQLAlchemyError:
        logger.exception(
            "예약 발송 최종 로그 마감 실패: event_id=%s, d_type=%s",
            event_id,
            d_type,
        )
        counts = await _finalize_failed_notification(
            db, log_id=log_id, fallback_failed=result.failed
        )
        return ProcessResult(
            event_id=event_id,
            d_type=d_type,
            skipped=False,
            accepted=counts.accepted,
            failed=counts.failed,
        )

    logger.info(
        f"발송 종료: event_id={event_id}, d_type={d_type}, status={final_status}, "
        f"accepted={result.accepted}, failed={result.failed}"
    )

    return ProcessResult(
        event_id=event_id,
        d_type=d_type,
        skipped=False,
        accepted=result.accepted,
        failed=result.failed,
    )


@dataclass
class TriggerResult:
    """트리거 결과 요약."""

    total_events: int
    processed: int
    skipped: int
    total_accepted: int
    total_failed: int


async def trigger_scheduled_notifications(
    db: AsyncSession,
    provider: PushProvider,
    *,
    target_date: date | None = None,
) -> TriggerResult:
    """예약 알림 트리거 (스케줄러/수동 공용)."""
    reclaimed = await reclaim_stale_scheduled_logs(db)
    if reclaimed:
        logger.info("stale 예약 로그 회수: count=%s", reclaimed)

    events_by_dtype = await find_events_due_for_notification(
        db, target_date=target_date
    )

    total_events = sum(len(evts) for evts in events_by_dtype.values())
    processed = 0
    skipped = 0
    total_accepted = 0
    total_failed = 0

    for d_type, events in events_by_dtype.items():
        for event in events:
            result = await process_single_event(db, provider, event, d_type)
            if result.skipped:
                skipped += 1
            else:
                processed += 1
                total_accepted += result.accepted
                total_failed += result.failed

    return TriggerResult(
        total_events=total_events,
        processed=processed,
        skipped=skipped,
        total_accepted=total_accepted,
        total_failed=total_failed,
    )


async def reclaim_stale_scheduled_logs(
    db: AsyncSession,
    *,
    now: datetime | None = None,
) -> int:
    """due 이벤트와 무관하게 오래된 예약 로그를 회수한다."""
    current = now or datetime.now(UTC)
    return await scheduled_repo.reclaim_stale_logs(
        db,
        cutoff=current - SCHEDULED_LOG_STALE_AFTER,
    )
