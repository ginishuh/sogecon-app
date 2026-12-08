from __future__ import annotations

import asyncio
import json
import socket
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol, cast
from urllib.parse import urlsplit

from pywebpush import WebPushException, webpush
from requests.exceptions import RequestException
from sqlalchemy.ext.asyncio import AsyncSession
from urllib3.exceptions import NameResolutionError

from ..config import get_settings
from ..crypto_utils import CryptoError, decrypt_str, is_push_encryption_effective
from ..errors import ApiError
from ..models import PushSubscription
from ..push_endpoint import (
    PUSH_REQUEST_TIMEOUT,
    InvalidPushEndpointError,
    NoRedirectPushSession,
    PushHostResolutionError,
    ensure_public_push_host,
    validate_push_endpoint,
)
from ..repositories import notifications as repo
from ..repositories import send_logs
from ..repositories.notifications import SubscriptionData, SubscriptionOwnershipError
from ..repositories.send_logs import SendLogItem

_HTTP_REDIRECT_MIN = 300
_HTTP_REDIRECT_MAX = 400
_PERMANENT_CLIENT_STATUSES = frozenset({400, 404, 410})


@dataclass(frozen=True)
class PushDeliveryOutcome:
    """단건 푸시 발송 결과(전송 전 차단/일시 DNS 실패/전송 후 불명 구분)."""

    ok: bool
    status_code: int | None
    retryable: bool = False
    uncertain: bool = False
    rejected: bool = False


def _is_dns_resolution_error(exc: BaseException) -> bool:
    """연결 전 DNS 이름 해석 실패인지 예외 체인을 따라 판별한다."""
    stack: list[BaseException] = [exc]
    seen: set[int] = set()
    while stack:
        current = stack.pop()
        ident = id(current)
        if ident in seen:
            continue
        seen.add(ident)
        if isinstance(current, (socket.gaierror, NameResolutionError)):
            return True
        if current.__cause__ is not None:
            stack.append(current.__cause__)
        if current.__context__ is not None:
            stack.append(current.__context__)
        for arg in current.args:
            if isinstance(arg, BaseException):
                stack.append(arg)
    return False


def is_permanent_push_status(status: int | None) -> bool:
    if status is None:
        return False
    return (
        _HTTP_REDIRECT_MIN <= status < _HTTP_REDIRECT_MAX
        or status in _PERMANENT_CLIENT_STATUSES
    )


class PushProvider(Protocol):
    def send(
        self, sub: PushSubscription, payload: dict[str, Any]
    ) -> tuple[bool, int | None]:
        """동기 발송 (테스트/단건용)."""
        ...

    async def send_async(
        self, sub: PushSubscription, payload: dict[str, Any]
    ) -> tuple[bool, int | None]:
        """비동기 발송 (배치/스케줄러용) — 스레드풀에서 실행."""
        ...


def _outcome_from_http_status(code: int) -> PushDeliveryOutcome:
    is_redirect = _HTTP_REDIRECT_MIN <= code < _HTTP_REDIRECT_MAX
    return PushDeliveryOutcome(
        ok=False,
        status_code=code,
        retryable=not is_permanent_push_status(code),
        rejected=is_redirect,
    )


class PyWebPushProvider:
    def __init__(self) -> None:
        self._webpush: Callable[..., Any] = webpush
        self._settings = get_settings()

    def _prepare_delivery(
        self, sub: PushSubscription
    ) -> tuple[dict[str, Any], dict[str, Any]] | PushDeliveryOutcome:
        try:
            endpoint = decrypt_str(cast(str, sub.endpoint))
            p256dh = decrypt_str(cast(str, sub.p256dh))
            auth = decrypt_str(cast(str, sub.auth))
        except CryptoError:
            # 복호화 실패는 키 복구 후 다음 예약 실행에서 재시도할 수 있게
            # failed로 둔다.
            return PushDeliveryOutcome(ok=False, status_code=None)
        try:
            hostname = validate_push_endpoint(endpoint)
            ensure_public_push_host(hostname)
        except InvalidPushEndpointError:
            return PushDeliveryOutcome(ok=False, status_code=None, rejected=True)
        except PushHostResolutionError:
            # HTTP 요청 시작 전 DNS 조회 실패 → 확정 미송신(재시도 가능)
            return PushDeliveryOutcome(ok=False, status_code=None, retryable=True)
        if not self._settings.vapid_private_key:
            return PushDeliveryOutcome(ok=False, status_code=None)
        subscription_info = {
            "endpoint": endpoint,
            "keys": {"p256dh": p256dh, "auth": auth},
        }
        vapid = {
            "vapid_private_key": self._settings.vapid_private_key,
            "vapid_claims": {"sub": self._settings.vapid_subject},
        }
        return subscription_info, vapid

    def send_detailed(
        self, sub: PushSubscription, payload: dict[str, Any]
    ) -> PushDeliveryOutcome:
        prepared = self._prepare_delivery(sub)
        if isinstance(prepared, PushDeliveryOutcome):
            return prepared
        subscription_info, vapid = prepared
        return self._dispatch_webpush(subscription_info, payload, vapid)

    def _dispatch_webpush(
        self,
        subscription_info: dict[str, Any],
        payload: dict[str, Any],
        vapid: dict[str, Any],
    ) -> PushDeliveryOutcome:
        try:
            with NoRedirectPushSession() as session:
                resp = self._webpush(
                    subscription_info=subscription_info,
                    data=json.dumps(payload),
                    timeout=PUSH_REQUEST_TIMEOUT,
                    requests_session=session,
                    **vapid,
                )
            status = getattr(resp, "status_code", None)
            if status is not None and int(status) >= _HTTP_REDIRECT_MIN:
                return _outcome_from_http_status(int(status))
            return PushDeliveryOutcome(
                ok=True,
                status_code=int(status) if status is not None else None,
            )
        except WebPushException as exc:
            status = getattr(getattr(exc, "response", None), "status_code", None)
            if status is None:
                return PushDeliveryOutcome(ok=False, status_code=None, uncertain=True)
            return _outcome_from_http_status(int(status))
        except (RequestException, OSError) as exc:
            is_dns = _is_dns_resolution_error(exc)
            # 소켓 연결 전 DNS 실패는 확정 미송신(재시도), 전송 후 오류는 불명(unknown).
            return PushDeliveryOutcome(
                ok=False,
                status_code=None,
                retryable=is_dns,
                uncertain=not is_dns,
            )
        except (ValueError, TypeError, RuntimeError):
            # 암호화·서명 등 전송 전 오류는 영구 거절로 재시도하지 않는다.
            return PushDeliveryOutcome(ok=False, status_code=None, rejected=True)

    def send(
        self, sub: PushSubscription, payload: dict[str, Any]
    ) -> tuple[bool, int | None]:
        outcome = self.send_detailed(sub, payload)
        return (outcome.ok, outcome.status_code)

    async def send_async(
        self, sub: PushSubscription, payload: dict[str, Any]
    ) -> tuple[bool, int | None]:
        """비동기 발송 — 스레드풀에서 동기 send() 실행."""
        return await asyncio.to_thread(self.send, sub, payload)

    async def send_detailed_async(
        self, sub: PushSubscription, payload: dict[str, Any]
    ) -> PushDeliveryOutcome:
        """비동기 상세 발송 — 스케줄러가 확정 미송신/차단/불명을 구분한다."""
        return await asyncio.to_thread(self.send_detailed, sub, payload)


@dataclass
class SendResult:
    accepted: int
    failed: int


def _ownership_error() -> ApiError:
    return ApiError(
        code="subscription_forbidden",
        detail="subscription_forbidden",
        status=403,
    )


async def save_subscription(
    db: AsyncSession, data: SubscriptionData, *, actor_member_id: int
) -> None:
    try:
        validate_push_endpoint(str(data.get("endpoint") or ""))
    except InvalidPushEndpointError as exc:
        raise ApiError(
            code="invalid_push_endpoint",
            detail="지원하지 않는 푸시 알림 주소입니다.",
            status=422,
        ) from exc
    try:
        await repo.upsert_subscription(db, data, actor_member_id=actor_member_id)
    except SubscriptionOwnershipError as exc:
        raise _ownership_error() from exc


async def delete_subscription(
    db: AsyncSession, *, endpoint: str, actor_member_id: int
) -> None:
    try:
        await repo.delete_subscription(
            db, endpoint=endpoint, actor_member_id=actor_member_id
        )
    except SubscriptionOwnershipError as exc:
        raise _ownership_error() from exc


_PUSH_URL_MAX_LEN = 512
_ASCII_CTRL_MAX = 0x20
_ASCII_DEL = 0x7F


def validate_push_url(raw: str | None) -> str | None:
    """푸시 알림 클릭 대상 URL은 same-origin 상대 경로(`/...`)만 허용한다."""
    if raw is None:
        return None
    trimmed = raw.strip()
    if not trimmed:
        return None
    if (
        len(trimmed) > _PUSH_URL_MAX_LEN
        or not trimmed.startswith("/")
        or trimmed.startswith("//")
        or "\\" in trimmed
        or any(ord(ch) < _ASCII_CTRL_MAX or ord(ch) == _ASCII_DEL for ch in trimmed)
    ):
        raise ValueError("알림 링크는 '/'로 시작하는 내부 경로만 허용됩니다.")
    parsed = urlsplit(trimmed)
    if parsed.scheme or parsed.netloc:
        raise ValueError("알림 링크는 '/'로 시작하는 내부 경로만 허용됩니다.")
    return trimmed


async def send_to_all(
    db: AsyncSession,
    provider: PushProvider,
    *,
    title: str,
    body: str,
    url: str | None = None,
) -> SendResult:
    try:
        safe_url = validate_push_url(url)
    except ValueError as exc:
        raise ApiError(
            code="invalid_push_url",
            detail=str(exc),
            status=422,
        ) from exc
    subs = await repo.list_active_subscriptions(db)
    payload = {
        "title": title,
        "body": body,
        **({"url": safe_url} if safe_url else {}),
    }
    return await _send_to_subscriptions(db, provider, subs, payload)


async def send_to_member(
    db: AsyncSession,
    provider: PushProvider,
    *,
    member_id: int,
    payload: dict[str, Any],
) -> SendResult:
    subs = await repo.list_active_subscriptions(db, member_id=member_id)
    return await _send_to_subscriptions(db, provider, subs, payload)


async def _send_to_subscriptions(
    db: AsyncSession,
    provider: PushProvider,
    subs: Sequence[PushSubscription],
    payload: dict[str, Any],
) -> SendResult:
    accepted = 0
    failed = 0
    log_items: list[SendLogItem] = []
    expired_hashes: list[str] = []
    for sub in subs:
        try:
            endpoint_plain = decrypt_str(cast(str, sub.endpoint))
        except CryptoError:
            failed += 1
            log_items.append(
                SendLogItem(
                    ok=False,
                    status_code=None,
                    stored_endpoint_hash=cast(str, sub.endpoint_hash),
                )
            )
            continue

        ok, status = await provider.send_async(sub, payload)
        if ok:
            accepted += 1
        else:
            failed += 1
            if status in (404, 410):
                expired_hashes.append(repo.hash_endpoint(endpoint_plain))
        log_items.append(
            SendLogItem(endpoint=endpoint_plain, ok=ok, status_code=status)
        )
    # DB: 발송 로그·만료 구독 정리는 bounded batch commit
    await send_logs.create_logs_batch(db, log_items)
    await repo.remove_by_endpoint_hashes(db, expired_hashes)
    return SendResult(accepted=accepted, failed=failed)


@dataclass
class SendLogReadData:
    created_at: str
    ok: bool
    status_code: int | None
    endpoint_tail: str | None


@dataclass
class NotificationStatsData:
    active_subscriptions: int
    recent_accepted: int
    recent_failed: int
    encryption_enabled: bool
    range_label: str
    failed_404: int | None
    failed_410: int | None
    failed_other: int | None


async def list_recent_send_logs(
    db: AsyncSession,
    *,
    limit: int,
) -> list[SendLogReadData]:
    rows = await send_logs.list_recent(db, limit=limit)
    out: list[SendLogReadData] = []
    for row in rows:
        created_dt = cast(datetime | None, row.created_at)
        out.append(
            SendLogReadData(
                created_at=created_dt.isoformat() if created_dt else "",
                ok=bool(cast(int, row.ok)),
                status_code=cast(int | None, row.status_code),
                endpoint_tail=cast(str | None, row.endpoint_tail),
            )
        )
    return out


async def get_notification_stats(
    db: AsyncSession,
    *,
    range_label: str,
    cutoff: datetime,
) -> NotificationStatsData:
    active = await repo.count_active_subscriptions(db)
    agg = await send_logs.aggregate_since(db, cutoff=cutoff)
    settings = get_settings()
    return NotificationStatsData(
        active_subscriptions=active,
        recent_accepted=agg.accepted,
        recent_failed=agg.failed,
        encryption_enabled=is_push_encryption_effective(settings),
        range_label=range_label,
        failed_404=agg.failed_404,
        failed_410=agg.failed_410,
        failed_other=agg.failed_other,
    )


async def prune_notification_logs(db: AsyncSession, *, days: int) -> int:
    return await send_logs.prune_older_than_days(db, days=days)
