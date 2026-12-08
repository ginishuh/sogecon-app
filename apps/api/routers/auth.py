"""인증 라우터.

계층 구조: router -> service -> repository
- 라우팅과 의존성 주입만 담당
- 비즈니스 로직은 services.auth_service에 위임
- 다른 모듈에서 사용하는 의존성(require_admin, require_member, is_admin)은
  service에서 재export하여 import 경로 유지
"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, Request
from pydantic import AfterValidator, BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..config import get_settings
from ..db import get_db
from ..passwords import validate_password_for_hash
from ..ratelimit import consume_limit
from ..services import password_reset_service, signup_service
from ..services.auth_service import (
    CurrentAdmin,
    CurrentMember,
    CurrentUser,
    activate_member,
    change_member_password,
    get_member_email,
    get_optional_member,
    get_session_info,
    limiter_login,
    login_member,
    logout,
    require_admin,
    require_any_permission,
    require_member,
    require_permission,
    require_super_admin,
)

__all__ = [
    "CurrentAdmin",
    "CurrentMember",
    "CurrentUser",
    "get_optional_member",
    "require_admin",
    "require_any_permission",
    "require_member",
    "require_permission",
    "require_super_admin",
]

router = APIRouter(prefix="/auth", tags=["auth"])

NewPassword = Annotated[str, AfterValidator(validate_password_for_hash)]


# ---- 요청 페이로드 ----


class LoginPayload(BaseModel):
    student_id: str
    password: str


class MemberLoginPayload(BaseModel):
    student_id: str
    password: str


class MemberActivatePayload(BaseModel):
    token: str
    password: NewPassword


class ChangePasswordPayload(BaseModel):
    current_password: str
    new_password: NewPassword


class PasswordResetRequestPayload(BaseModel):
    student_id: str = Field(min_length=1, max_length=20)
    email: str = Field(min_length=3, max_length=255)


class PasswordResetConfirmPayload(BaseModel):
    token: str = Field(min_length=1, max_length=512)
    password: NewPassword


# ---- 통합 로그인/로그아웃 ----


@router.post("/login")
async def login(
    payload: LoginPayload, request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """통합 로그인 (MemberAuth 단일 경로, /auth/member/login과 동일 버킷 공유)."""
    return await login_member(db, request, payload.student_id, payload.password)


@router.post("/logout", status_code=204)
async def logout_endpoint(request: Request) -> None:
    """로그아웃 (세션 제거)."""
    logout(request)


@router.get("/me")
async def me(admin: CurrentAdmin = Depends(require_admin)) -> dict[str, str | int]:
    """관리자 자기정보 (하위호환)."""
    return {"id": admin.id, "email": admin.email}


# ---- 멤버 전용 엔드포인트 ----


@router.post("/member/login")
async def member_login(
    payload: MemberLoginPayload,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """멤버 로그인."""
    return await login_member(db, request, payload.student_id, payload.password)


@router.post(
    "/member/signup",
    response_model=schemas.SignupRequestRead,
    status_code=201,
)
async def member_signup(
    payload: schemas.SignupRequestCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> schemas.SignupRequestRead:
    """신규 가입신청 생성."""
    settings = get_settings()
    consume_limit(
        limiter_login,
        request,
        settings.rate_limit_signup,
        scope="member_signup",
    )
    row = await signup_service.create_signup_request(db, payload)
    return schemas.SignupRequestRead.model_validate(row)


@router.post("/member/logout", status_code=204)
async def member_logout(request: Request) -> None:
    """멤버 로그아웃."""
    logout(request)


@router.get("/member/me")
async def member_me(
    request: Request,
    db: AsyncSession = Depends(get_db),
    m: CurrentMember = Depends(require_member),
) -> dict[str, str]:
    """멤버 이메일 조회."""
    return await get_member_email(db, request, m)


@router.post("/member/activate")
async def member_activate_endpoint(
    payload: MemberActivatePayload,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """멤버 활성화 (토큰 검증 후 계정 생성/비밀번호 설정)."""
    return await activate_member(db, request, payload.token, payload.password)


@router.post("/member/change-password")
async def change_password(
    payload: ChangePasswordPayload,
    request: Request,
    db: AsyncSession = Depends(get_db),
    m: CurrentMember = Depends(require_member),
) -> dict[str, str]:
    """비밀번호 변경."""
    return await change_member_password(
        db, request, m, payload.current_password, payload.new_password
    )


@router.post("/member/password-reset/request", status_code=202)
async def request_password_reset(
    payload: PasswordResetRequestPayload,
    request: Request,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """비밀번호 재설정 메일 요청.

    학번·이메일 일치 여부와 관계없이 같은 응답을 돌려주고, 발송은 응답 이후
    백그라운드에서 처리해 계정 존재 여부가 드러나지 않게 한다.
    """
    message = await password_reset_service.prepare_password_reset_email(
        db, request, student_id=payload.student_id, email=payload.email
    )
    if message is not None:
        background_tasks.add_task(
            password_reset_service.deliver_password_reset_email, message
        )
    return {"ok": "true"}


@router.post("/member/password-reset/confirm")
async def confirm_password_reset(
    payload: PasswordResetConfirmPayload,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    """재설정 링크 토큰 검증 후 새 비밀번호 저장."""
    return await password_reset_service.confirm_password_reset(
        db, request, token=payload.token, new_password=payload.password
    )


# ---- 세션 조회 ----


@router.get("/session")
async def session(
    request: Request, db: AsyncSession = Depends(get_db)
) -> dict[str, object]:
    """통합 세션 조회. directory_consent_at·directory_choice_at를 포함한다."""
    return await get_session_info(db, request)
