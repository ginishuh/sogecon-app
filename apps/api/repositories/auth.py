"""인증 관련 데이터 액세스 계층.

세션/권한 확인은 service 계층에서 처리하며, 이 모듈은 DB 조회/저장만 담당한다.
"""
from __future__ import annotations

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Member, MemberAuth


async def get_member_with_auth_by_student_id(
    db: AsyncSession, student_id: str
) -> tuple[Member | None, MemberAuth | None]:
    """학번으로 멤버와 인증 정보를 단일 LEFT JOIN 쿼리로 조회."""
    stmt = (
        select(Member, MemberAuth)
        .outerjoin(MemberAuth, MemberAuth.student_id == Member.student_id)
        .where(Member.student_id == student_id)
    )
    row = (await db.execute(stmt)).first()
    if row is None:
        return None, None
    return row[0], row[1]


async def get_member_auth_for_update(
    db: AsyncSession, student_id: str
) -> MemberAuth | None:
    """멤버 인증 행을 트랜잭션 끝까지 잠그고 최신 값으로 읽는다."""
    stmt = (
        select(MemberAuth)
        .where(MemberAuth.student_id == student_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return (await db.execute(stmt)).scalars().first()


async def get_member_with_auth_for_update(
    db: AsyncSession, student_id: str
) -> tuple[Member | None, MemberAuth | None]:
    """Member → MemberAuth 고정 순서로 행을 잠그고 최신 상태를 읽는다.

    이메일 변경·비밀번호 변경·재설정이 같은 순서로 잠가 교착과
    검증-커밋 사이 경합(TOCTOU)을 차단한다.
    """
    member_stmt = (
        select(Member)
        .where(Member.student_id == student_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    member = (await db.execute(member_stmt)).scalars().first()
    if member is None:
        return None, None
    auth = await get_member_auth_for_update(db, student_id)
    return member, auth


async def get_member_auth_by_student_id(
    db: AsyncSession, student_id: str
) -> MemberAuth | None:
    """학번으로 멤버 인증 정보 조회."""
    stmt = select(MemberAuth).where(MemberAuth.student_id == student_id)
    result = await db.execute(stmt)
    return result.scalars().first()


async def update_member_auth_password(
    db: AsyncSession,
    auth: MemberAuth,
    password_hash: str,
) -> MemberAuth:
    """멤버 인증 정보의 비밀번호 업데이트."""
    setattr(auth, "password_hash", password_hash)
    await db.commit()
    return auth


async def replace_member_auth_password_if_unchanged(
    db: AsyncSession,
    auth: MemberAuth,
    *,
    expected_hash: str,
    password_hash: str,
) -> bool:
    """기존 해시가 그대로일 때만 비밀번호를 바꾼다(동시 요청 중 하나만 성공)."""
    stmt = (
        update(MemberAuth)
        .where(MemberAuth.id == auth.id)
        .where(MemberAuth.password_hash == expected_hash)
        .values(password_hash=password_hash)
        .returning(MemberAuth.id)
    )
    changed = (await db.execute(stmt)).scalar_one_or_none() is not None
    await db.commit()
    return changed


async def stage_member_auth(
    db: AsyncSession,
    *,
    member_id: int,
    student_id: str,
    password_hash: str,
) -> None:
    """멤버 인증 정보를 만들거나 비밀번호를 바꾸되 커밋하지 않는다.

    호출자가 다른 변경(가입신청 상태 등)과 한 트랜잭션으로 커밋한다.
    """
    auth = await get_member_auth_by_student_id(db, student_id)
    if auth is None:
        db.add(
            MemberAuth(
                member_id=member_id,
                student_id=student_id,
                password_hash=password_hash,
            )
        )
    else:
        setattr(auth, "password_hash", password_hash)
    await db.flush()


async def member_has_auth(db: AsyncSession, member_id: int) -> bool:
    """회원이 첫 로그인 설정(비밀번호 생성)을 마쳤는지."""
    stmt = select(MemberAuth.id).where(MemberAuth.member_id == member_id).limit(1)
    return (await db.execute(stmt)).first() is not None
