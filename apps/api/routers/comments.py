"""댓글 라우터"""
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..db import get_db
from ..services import comments_service
from ..services.auth_service import has_any_permission
from .auth import require_member

router = APIRouter(prefix="/comments", tags=["comments"])


@router.get("/", response_model=list[schemas.CommentRead])
async def list_comments(
    post_id: int,
    db: AsyncSession = Depends(get_db),
) -> list[schemas.CommentRead]:
    """특정 게시글의 댓글 목록 조회"""
    comments = await comments_service.list_comments_by_post(db, post_id)
    result: list[schemas.CommentRead] = []
    for comment in comments:
        comment_read = schemas.CommentRead.model_validate(comment)
        comment_read.author_name = comment.author.name if comment.author else None
        result.append(comment_read)
    return result


@router.post("/", response_model=schemas.CommentRead, status_code=201)
async def create_comment(
    payload: schemas.CommentCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> schemas.CommentRead:
    """댓글 작성 (회원 또는 관리자)"""
    # 보안: author_id는 클라이언트 입력 무시, student_id로 DB에서 member 조회
    # 레거시 세션(admin_users.id가 저장된 경우)에서도 올바른 author_id 사용
    member = await require_member(request, db)
    comment = await comments_service.create_comment_by_student_id(
        db, payload, member.student_id
    )
    return schemas.CommentRead.model_validate(comment)


@router.delete("/{comment_id}", status_code=204)
async def delete_comment(
    comment_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> None:
    """댓글 삭제 (본인 또는 admin_posts 권한 관리자)"""
    member = await require_member(request, db)
    if member.id is None:
        raise HTTPException(
            status_code=500, detail="Member ID is None"
        ) from None
    can_moderate = await has_any_permission(db, request, ("admin_posts",))
    await comments_service.delete_comment(db, comment_id, member.id, can_moderate)
