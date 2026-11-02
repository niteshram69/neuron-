"""Ownership and calendar invariants for deterministic training plans.

This layer intentionally stores only account-authored planning facts. It does
not choose sessions, infer recovery/readiness, link a completed session to a
workout, or make any medical/performance claim.
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import PlannedSession, TrainingPlan


MAX_PLANNED_SESSIONS_PER_PLAN = 500
HTTP_UNPROCESSABLE_CONTENT = 422


def get_owned_training_plan_or_404(db: Session, plan_id: str, *, user_id: str) -> TrainingPlan:
    """Return only a caller-owned plan without disclosing another account's ID."""

    plan = db.scalar(
        select(TrainingPlan).where(TrainingPlan.id == plan_id, TrainingPlan.user_id == user_id)
    )
    if plan is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Training plan not found.")
    return plan


def get_owned_planned_session_or_404(
    db: Session, session_id: str, *, plan_id: str
) -> PlannedSession:
    """Return only a session nested under the already-owned plan."""

    planned_session = db.scalar(
        select(PlannedSession).where(
            PlannedSession.id == session_id,
            PlannedSession.plan_id == plan_id,
        )
    )
    if planned_session is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Planned session not found.")
    return planned_session


def list_training_plans_for_user(
    db: Session,
    *,
    user_id: str,
    limit: int,
    status_filter: str | None = None,
) -> list[TrainingPlan]:
    statement = select(TrainingPlan).where(TrainingPlan.user_id == user_id)
    if status_filter is not None:
        statement = statement.where(TrainingPlan.status == status_filter)
    return list(
        db.scalars(
            statement.order_by(
                TrainingPlan.start_date.asc(),
                TrainingPlan.updated_at.desc(),
                TrainingPlan.id.desc(),
            ).limit(limit)
        )
    )


def list_planned_sessions_for_plan(
    db: Session,
    *,
    plan_id: str,
    limit: int,
    start_date: date | None = None,
    end_date: date | None = None,
) -> list[PlannedSession]:
    """List a bounded slice of sessions in a UTC calendar date window."""

    statement = select(PlannedSession).where(PlannedSession.plan_id == plan_id)
    if start_date is not None:
        start_at = datetime.combine(start_date, time.min, tzinfo=timezone.utc)
        statement = statement.where(PlannedSession.scheduled_at >= start_at)
    if end_date is not None:
        # Half-open boundary includes every time on end_date and remains safe
        # across database timestamp precisions.
        end_exclusive = datetime.combine(
            end_date + timedelta(days=1), time.min, tzinfo=timezone.utc
        )
        statement = statement.where(PlannedSession.scheduled_at < end_exclusive)
    return list(
        db.scalars(
            statement.order_by(PlannedSession.scheduled_at.asc(), PlannedSession.id.asc()).limit(limit)
        )
    )


def validate_session_within_plan(plan: TrainingPlan, scheduled_at: datetime) -> None:
    """Keep each session inside its inclusive plan date window."""

    scheduled_date = scheduled_at.date()
    if scheduled_date < plan.start_date or scheduled_date > plan.end_date:
        raise HTTPException(
            status_code=HTTP_UNPROCESSABLE_CONTENT,
            detail="scheduled_at must fall within the training plan date range.",
        )


def validate_plan_window_contains_existing_sessions(
    db: Session,
    plan: TrainingPlan,
    *,
    start_date: date,
    end_date: date,
) -> None:
    """Reject a plan window edit that would orphan existing scheduled sessions."""

    scheduled_at_values = db.scalars(
        select(PlannedSession.scheduled_at).where(PlannedSession.plan_id == plan.id)
    )
    for scheduled_at in scheduled_at_values:
        scheduled_date = scheduled_at.date()
        if scheduled_date < start_date or scheduled_date > end_date:
            raise HTTPException(
                status_code=HTTP_UNPROCESSABLE_CONTENT,
                detail=(
                    "training plan date range cannot exclude an existing planned session. "
                    "Move or update that session first."
                ),
            )


def ensure_session_capacity(db: Session, *, plan_id: str) -> None:
    """Keep a calendar plan bounded even if clients repeatedly create sessions."""

    count = db.scalar(
        select(func.count(PlannedSession.id)).where(PlannedSession.plan_id == plan_id)
    )
    if int(count or 0) >= MAX_PLANNED_SESSIONS_PER_PLAN:
        raise HTTPException(
            status_code=HTTP_UNPROCESSABLE_CONTENT,
            detail=(
                f"a training plan cannot contain more than {MAX_PLANNED_SESSIONS_PER_PLAN} sessions."
            ),
        )
