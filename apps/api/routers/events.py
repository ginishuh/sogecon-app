from __future__ import annotations

from typing import cast

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..db import get_db
from ..services import events_service
from .auth import (
    CurrentMember,
    CurrentUser,
    require_member,
    require_permission,
)

router = APIRouter(prefix="/events", tags=["events"])


@router.get("/", response_model=list[schemas.EventRead])
async def list_events(
    limit: int = Query(10, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
) -> list[schemas.EventRead]:
    events = await events_service.list_events(db, limit=limit, offset=offset)
    return [schemas.EventRead.model_validate(event) for event in events]


@router.get("/{event_id}", response_model=schemas.EventRead)
async def get_event(
    event_id: int, db: AsyncSession = Depends(get_db)
) -> schemas.EventRead:
    event = await events_service.get_event(db, event_id)
    return schemas.EventRead.model_validate(event)


@router.post("/", response_model=schemas.EventRead, status_code=201)
async def create_event(
    payload: schemas.EventCreate,
    db: AsyncSession = Depends(get_db),
    _admin: CurrentUser = Depends(
        require_permission("admin_events", allow_admin_fallback=False)
    ),
) -> schemas.EventRead:
    event = await events_service.create_event(db, payload)
    return schemas.EventRead.model_validate(event)


@router.post("/{event_id}/rsvp", response_model=schemas.RSVPRead, status_code=201)
async def create_rsvp(
    event_id: int,
    payload: schemas.RSVPStatusUpdate,
    db: AsyncSession = Depends(get_db),
    member: CurrentMember = Depends(require_member),
) -> schemas.RSVPRead:
    rsvp = await events_service.upsert_rsvp_status(
        db,
        event_id=event_id,
        member_id=cast(int, member.id),
        status=payload.status,
    )
    return schemas.RSVPRead.model_validate(rsvp)
