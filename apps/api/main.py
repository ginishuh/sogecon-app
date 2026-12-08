import logging
import time
import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal, cast
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.utils import get_openapi
from fastapi.staticfiles import StaticFiles
from sentry_sdk import get_current_scope
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.middleware.sessions import SessionMiddleware
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp

from . import models, models_directory_view
from .config import get_settings
from .csrf import CsrfOriginMiddleware
from .db import dispose_engine
from .error_messages import (
    code_and_detail_from_http_detail,
    public_problem_code_and_detail,
    user_detail_for_code,
)
from .errors import ApiError
from .logging_utils import (
    describe_exception,
    emit_error_event,
    log_json,
    reset_request_id,
    set_request_id,
)
from .observability import init_sentry
from .problem_details import (
    ProblemDetailsResponse,
    ValidationErrorItem,
    problem_details_body,
    validation_problem,
)
from .ratelimit import create_limiter
from .routers import (
    admin_events,
    admin_hero,
    admin_members,
    admin_posts,
    admin_profile_changes,
    admin_signup_requests,
    auth,
    board_posts,
    comments,
    events,
    hero,
    members,
    notifications,
    posts,
    profile,
    rsvps,
    rum,
    support,
    uploads,
)
from .scheduler import shutdown_scheduler, start_scheduler

settings = get_settings()
init_sentry(settings)
if models_directory_view.DirectoryViewRequest.metadata is not models.Base.metadata:
    raise RuntimeError("DirectoryViewRequest must use the shared SQLAlchemy metadata")


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
    """앱 시작/종료 시 리소스 관리."""
    # startup: 스케줄러 시작
    start_scheduler()
    yield
    # shutdown: 스케줄러 종료 후 DB 커넥션 풀 정리
    shutdown_scheduler()
    await dispose_engine()


app = FastAPI(title="Alumni API", version="0.1.0", lifespan=lifespan)

request_logger = logging.getLogger("apps.api.request")
error_logger = logging.getLogger("apps.api.error")

HTTP_STATUS_SERVER_ERROR = 500
HTTP_STATUS_TOO_MANY_REQUESTS = 429
HTTP_STATUS_UNPROCESSABLE_ENTITY = 422

_PROBLEM_ERROR_RESPONSE_REF: dict[str, str] = {
    "$ref": "#/components/responses/ProblemDetailsError",
}
_PROBLEM_ERROR_STATUSES = frozenset(
    {"400", "401", "403", "404", "409", "422", "429", "500", "502"}
)
_OPENAPI_HTTP_METHODS = frozenset(
    {"get", "post", "put", "patch", "delete", "options", "head", "trace"}
)
_LEGACY_OPENAPI_ERROR_SCHEMAS = frozenset(
    {"HTTPValidationError", "ValidationError"}
)


def _wire_operation_problem_responses(schema: dict[str, object]) -> None:
    paths = cast(dict[str, Any], schema.get("paths"))
    if not paths:
        return
    for path_item_any in paths.values():
        path_item = cast(dict[str, Any], path_item_any)
        for method, operation_any in path_item.items():
            if method not in _OPENAPI_HTTP_METHODS:
                continue
            operation = cast(dict[str, Any], operation_any)
            responses_obj = operation.get("responses")
            if not isinstance(responses_obj, dict):
                responses_obj = {}
                operation["responses"] = responses_obj
            responses = cast(dict[str, Any], responses_obj)
            for status in sorted(_PROBLEM_ERROR_STATUSES):
                responses[status] = dict(_PROBLEM_ERROR_RESPONSE_REF)


def _prune_legacy_openapi_error_schemas(schema: dict[str, object]) -> None:
    components = cast(dict[str, Any], schema.get("components"))
    if not components:
        return
    schemas = cast(dict[str, Any], components.get("schemas"))
    if not schemas:
        return
    for name in _LEGACY_OPENAPI_ERROR_SCHEMAS:
        schemas.pop(name, None)


def _problem_json_response(
    request: Request,
    body: dict[str, object],
    *,
    status: int,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    request_id = getattr(request.state, "request_id", None)
    if request_id and "request_id" not in body:
        body = {**body, "request_id": request_id}
    response = JSONResponse(body, status_code=status, headers=headers)
    if request_id:
        response.headers.setdefault("X-Request-Id", request_id)
    return response


def _install_openapi_problem_details() -> None:
    def custom_openapi() -> dict[str, object]:
        if app.openapi_schema:
            return app.openapi_schema
        schema = get_openapi(
            title=app.title,
            version=app.version,
            routes=app.routes,
        )
        components = schema.setdefault("components", {})
        schemas = components.setdefault("schemas", {})
        validation_item_schema = ValidationErrorItem.model_json_schema(
            ref_template="#/components/schemas/{model}",
        )
        validation_item_schema.pop("$defs", None)
        schemas["ValidationErrorItem"] = validation_item_schema
        problem_schema = ProblemDetailsResponse.model_json_schema(
            ref_template="#/components/schemas/{model}",
        )
        problem_schema.pop("$defs", None)
        errors_prop = cast(
            dict[str, object],
            problem_schema.get("properties", {}).get("errors", {}),
        )
        any_of = errors_prop.get("anyOf")
        if isinstance(any_of, list) and any_of:
            array_schema = cast(dict[str, object], any_of[0])
            array_schema["items"] = {
                "$ref": "#/components/schemas/ValidationErrorItem",
            }
        schemas["ProblemDetails"] = problem_schema
        responses = components.setdefault("responses", {})
        responses["ProblemDetailsError"] = {
            "description": "Problem Details error response",
            "content": {
                "application/json": {
                    "schema": {"$ref": "#/components/schemas/ProblemDetails"},
                }
            },
        }
        _wire_operation_problem_responses(schema)
        _prune_legacy_openapi_error_schemas(schema)
        app.openapi_schema = schema
        return schema

    setattr(app, "openapi", custom_openapi)


# Session cookies (for admin auth)
# - 기본: APP_ENV == 'prod'일 때 Secure 적용
# - 별도 도메인(크로스 사이트) 전환 시에는
#   COOKIE_SAMESITE=none, COOKIE_SECURE=true 권장
SameSite = Literal["lax", "strict", "none"]
_same_site: SameSite = cast(SameSite, settings.cookie_same_site)

_secure_default = settings.app_env == "prod"
_https_only = (
    settings.cookie_secure if settings.cookie_secure is not None else _secure_default
)

media_root = Path(settings.media_root)
media_root.mkdir(parents=True, exist_ok=True)
media_mount_path = urlsplit(settings.media_url_base).path or "/"
if not media_mount_path.startswith("/"):
    media_mount_path = f"/{media_mount_path}"
app.mount(
    media_mount_path,
    StaticFiles(directory=str(media_root)),
    name="media",
)

class RequestContextMiddleware(BaseHTTPMiddleware):
    def __init__(self, app: ASGIApp) -> None:
        super().__init__(app)

    async def dispatch(
        self, request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        request_id = request.headers.get("x-request-id") or uuid.uuid4().hex
        request.state.request_id = request_id
        token = set_request_id(request_id)
        start = time.perf_counter()
        scope = get_current_scope()
        scope.set_tag("request_id", request_id)
        scope.set_tag("http.method", request.method)
        scope.set_tag("http.path", request.url.path)
        try:
            response = await call_next(request)
            duration_ms = (time.perf_counter() - start) * 1000
            response.headers.setdefault("X-Request-Id", request_id)
            log_json(
                request_logger,
                logging.INFO,
                "request_complete",
                method=request.method,
                path=request.url.path,
                http_status=response.status_code,
                duration_ms=round(duration_ms, 2),
            )
            return response
        finally:
            scope.remove_tag("request_id")
            scope.remove_tag("http.method")
            scope.remove_tag("http.path")
            reset_request_id(token)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    def __init__(self, app: ASGIApp) -> None:
        super().__init__(app)

    async def dispatch(
        self, request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call_next(request)
        # Minimal, safe-by-default headers for APIs
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("Permissions-Policy", "interest-cohort=()")
        # Avoid caching sensitive API responses by default
        response.headers.setdefault("Cache-Control", "no-store")
        return response


# Rate limiting (per-IP; default from settings)
limiter = create_limiter(settings)
app.state.limiter = limiter
def unhandled_exception_handler(request: Request, exc: Exception) -> Response:
    request_id = getattr(request.state, "request_id", None)
    status = HTTP_STATUS_SERVER_ERROR
    body = problem_details_body(
        status=status,
        code="internal_error",
        detail=user_detail_for_code("internal_error", status=status),
        request_id=request_id,
    )
    log_json(
        error_logger,
        logging.ERROR,
        "unhandled_exception",
        code="internal_error",
        http_status=status,
        method=request.method,
        path=request.url.path,
        error=describe_exception(exc),
        request_id=request_id,
    )
    emit_error_event(
        {
            "code": "internal_error",
            "status": status,
            "path": request.url.path,
            "method": request.method,
            "request_id": request_id,
            "error": describe_exception(exc),
            "level": "error",
        }
    )
    response = JSONResponse(body, status_code=status)
    if request_id:
        response.headers.setdefault("X-Request-Id", request_id)
    return response


app.add_exception_handler(Exception, unhandled_exception_handler)

# Starlette 미들웨어는 LIFO 순서로 실행된다(마지막 등록이 가장 바깥).
# 실행 순서(요청 기준):
# GZip → RequestContext → SecurityHeaders → CORS → SlowAPI → Session → CsrfOrigin
# - OPTIONS preflight는 SlowAPI를 소비하지 않고 CORS가 즉시 응답
# - SlowAPI 429 / CSRF 403 응답에도 CORS·보안 헤더·X-Request-Id가 포함됨
app.add_middleware(CsrfOriginMiddleware)
app.add_middleware(
    SessionMiddleware,
    secret_key=settings.jwt_secret,
    same_site=_same_site,
    https_only=_https_only,
    domain=settings.cookie_domain or None,
    max_age=settings.session_max_age or None,  # 0이면 세션 쿠키
)
app.add_middleware(SlowAPIMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(RequestContextMiddleware)
app.add_middleware(GZipMiddleware, minimum_size=1000)


@app.get("/healthz")
def healthcheck() -> dict[str, bool]:
    return {"ok": True}


# Domain → HTTP 매핑 (전역 핸들러, Problem Details 형식 간소 버전)
def _status_for(exc: ApiError) -> int:
    if exc.status is not None:
        return exc.status
    # 기본 폴백(안 쓰이도록 status를 각 예외에 지정)
    return 400


@app.exception_handler(ApiError)
async def _handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
    status = _status_for(exc)
    internal_detail = exc.detail or exc.code
    public_code, public_detail = public_problem_code_and_detail(
        status=status,
        code=exc.code,
        detail=internal_detail if internal_detail != exc.code else None,
    )
    request_id = getattr(request.state, "request_id", None)
    body = problem_details_body(
        status=status,
        code=public_code,
        detail=public_detail,
        request_id=request_id,
    )
    level = (
        logging.ERROR
        if status >= HTTP_STATUS_SERVER_ERROR
        else logging.WARNING
    )
    log_json(
        error_logger,
        level,
        "api_error",
        code=exc.code,
        http_status=status,
        method=request.method,
        path=request.url.path,
        detail=internal_detail,
        request_id=request_id,
    )
    if status >= HTTP_STATUS_SERVER_ERROR:
        emit_error_event(
            {
                "code": exc.code,
                "status": status,
                "path": request.url.path,
                "method": request.method,
                "request_id": request_id,
                "detail": internal_detail,
                "level": "error",
            }
        )
    response = JSONResponse(body, status_code=status)
    if request_id:
        response.headers.setdefault("X-Request-Id", request_id)
    return response


# Keep a reference for static analyzers (decorator registers this handler)
_ = _handle_api_error


def _http_exception_headers(
    exc: StarletteHTTPException,
) -> dict[str, str] | None:
    if not exc.headers:
        return None
    return {str(key): str(value) for key, value in exc.headers.items()}


@app.exception_handler(StarletteHTTPException)
async def _handle_http_exception(
    request: Request,
    exc: StarletteHTTPException,
) -> JSONResponse:
    code, detail = code_and_detail_from_http_detail(
        exc.detail,
        status=exc.status_code,
    )
    request_id = getattr(request.state, "request_id", None)
    if exc.status_code >= HTTP_STATUS_SERVER_ERROR:
        internal_detail = str(exc.detail)
        log_json(
            error_logger,
            logging.ERROR,
            "http_exception",
            code=code,
            http_status=exc.status_code,
            method=request.method,
            path=request.url.path,
            detail=internal_detail,
            request_id=request_id,
        )
        emit_error_event(
            {
                "code": code,
                "status": exc.status_code,
                "path": request.url.path,
                "method": request.method,
                "request_id": request_id,
                "detail": internal_detail,
                "level": "error",
            }
        )
    return _problem_json_response(
        request,
        problem_details_body(
            status=exc.status_code,
            code=code,
            detail=detail,
            request_id=request_id,
        ),
        status=exc.status_code,
        headers=_http_exception_headers(exc),
    )


@app.exception_handler(RequestValidationError)
async def _handle_validation_error(
    request: Request,
    exc: RequestValidationError,
) -> JSONResponse:
    request_id = getattr(request.state, "request_id", None)
    body = validation_problem(errors=list(exc.errors()), request_id=request_id)
    response = JSONResponse(body, status_code=HTTP_STATUS_UNPROCESSABLE_ENTITY)
    if request_id:
        response.headers.setdefault("X-Request-Id", request_id)
    return response


@app.exception_handler(RateLimitExceeded)
async def _handle_rate_limit(
    request: Request,
    exc: RateLimitExceeded,
) -> JSONResponse:
    request_id = getattr(request.state, "request_id", None)
    status = HTTP_STATUS_TOO_MANY_REQUESTS
    log_json(
        error_logger,
        logging.WARNING,
        "rate_limit_exceeded",
        code="rate_limit_exceeded",
        http_status=status,
        method=request.method,
        path=request.url.path,
        detail=str(exc),
        request_id=request_id,
    )
    return _problem_json_response(
        request,
        problem_details_body(
            status=status,
            code="rate_limit_exceeded",
            detail=user_detail_for_code("rate_limit_exceeded", status=status),
            request_id=request_id,
        ),
        status=status,
    )


_ = _handle_http_exception
_ = _handle_validation_error
_ = _handle_rate_limit


app.include_router(members.router)
app.include_router(posts.router)
app.include_router(board_posts.router)
app.include_router(comments.router)
app.include_router(events.router)
app.include_router(rsvps.router)
app.include_router(auth.router)
app.include_router(hero.router)
app.include_router(notifications.router)
app.include_router(support.router)
app.include_router(profile.router)
app.include_router(rum.router)
app.include_router(uploads.router)
app.include_router(admin_posts.router)
app.include_router(admin_events.router)
app.include_router(admin_hero.router)
app.include_router(admin_members.router)
app.include_router(admin_signup_requests.router)
app.include_router(admin_profile_changes.router)

_install_openapi_problem_details()
