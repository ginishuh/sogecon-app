"""쿠키 인증 상태 변경 요청의 Origin/Referer/Sec-Fetch-Site 기반 CSRF 방어."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import cast
from urllib.parse import urlsplit

from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp

from .config import Settings, get_settings
from .error_messages import user_detail_for_code
from .problem_details import problem_details_body

_UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
_STRICT_MISSING_HEADER_ENVS = frozenset({"prod", "staging"})
_SAFE_FETCH_SITES = frozenset({"same-origin", "none"})


def _normalize_origin(raw: str | None) -> str | None:
    if not raw:
        return None
    candidate = raw.strip()
    if not candidate or candidate.lower() == "null":
        return None
    try:
        parsed = urlsplit(candidate)
    except ValueError:
        return None
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"


def _allowed_origins(request: Request, settings: Settings) -> set[str]:
    origins: set[str] = set()
    for raw in settings.cors_origins:
        normalized = _normalize_origin(raw)
        if normalized:
            origins.add(normalized)
    public_origin = _normalize_origin(settings.public_site_url)
    if public_origin:
        origins.add(public_origin)
    host = request.headers.get("host")
    if host:
        self_origin = _normalize_origin(f"{request.url.scheme}://{host}")
        if self_origin:
            origins.add(self_origin)
    return origins


def _has_session_cookie(request: Request) -> bool:
    if "session" in request.cookies:
        return True
    session_obj: object = request.scope.get("session")
    return isinstance(session_obj, dict) and bool(
        cast(dict[object, object], session_obj)
    )


def _is_csrf_origin_allowed(request: Request, settings: Settings) -> bool:
    allowed = _allowed_origins(request, settings)
    origin_header = request.headers.get("origin")
    if origin_header is not None:
        normalized = _normalize_origin(origin_header)
        return normalized is not None and normalized in allowed

    referer_header = request.headers.get("referer")
    if referer_header is not None:
        normalized = _normalize_origin(referer_header)
        return normalized is not None and normalized in allowed

    fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
    if fetch_site:
        return fetch_site in _SAFE_FETCH_SITES

    if (
        _has_session_cookie(request)
        and (settings.app_env or "").strip().lower() in _STRICT_MISSING_HEADER_ENVS
    ):
        return False
    return True


def _csrf_forbidden_response(request: Request) -> JSONResponse:
    request_id = getattr(request.state, "request_id", None)
    body = problem_details_body(
        status=403,
        code="csrf_origin_forbidden",
        detail=user_detail_for_code("csrf_origin_forbidden", status=403),
        request_id=request_id,
    )
    response = JSONResponse(body, status_code=403)
    if request_id:
        response.headers.setdefault("X-Request-Id", request_id)
    return response


class CsrfOriginMiddleware(BaseHTTPMiddleware):
    """상태 변경 요청에 대해 Origin/Referer/Sec-Fetch-Site를 검증한다."""

    def __init__(self, app: ASGIApp) -> None:
        super().__init__(app)

    async def dispatch(
        self, request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        if request.method.upper() in _UNSAFE_METHODS:
            settings = get_settings()
            if not _is_csrf_origin_allowed(request, settings):
                return _csrf_forbidden_response(request)
        return await call_next(request)
