"""Account-scoped goals backed only by canonical workout facts."""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import Device, Goal, Workout
from app.schemas.contracts import GoalKind, GoalProgressRead, GoalTargetUnit


def get_owned_goal_or_404(db: Session, goal_id: str, *, user_id: str) -> Goal:
    """Find one goal without revealing whether another account owns its ID."""

    goal = db.scalar(select(Goal).where(Goal.id == goal_id, Goal.user_id == user_id))
    if goal is None:
        from fastapi import HTTPException, status

        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Goal not found.")
    return goal


def list_goals_for_user(db: Session, *, user_id: str, limit: int) -> list[Goal]:
    return list(
        db.scalars(
            select(Goal)
            .where(Goal.user_id == user_id)
            .order_by(Goal.updated_at.desc(), Goal.created_at.desc(), Goal.id.desc())
            .limit(limit)
        )
    )


def calculate_goal_progress(db: Session, goal: Goal) -> GoalProgressRead:
    """Derive transparent progress from persisted workout fields, never scores.

    Progress is a whole-account aggregate of retained canonical workouts.  An
    optional activity filter narrows the exact facts counted.  We deliberately
    do not auto-complete a goal or derive HRV, readiness, VO2, power, or other
    physiological values here.
    """

    kind = GoalKind(goal.kind)
    unit = GoalTargetUnit(goal.target_unit)

    if kind is GoalKind.workout_count:
        value_expression = func.count(Workout.id)
        included_expression = func.count(Workout.id)
    elif kind is GoalKind.distance:
        # A distance goal only includes workouts that explicitly reported a
        # distance. Coalescing the aggregate (rather than every row) preserves
        # the difference between a missing fact and a zero-value total.
        value_expression = func.coalesce(func.sum(Workout.distance_meters), 0.0)
        included_expression = func.count(Workout.distance_meters)
    elif kind is GoalKind.duration:
        value_expression = func.coalesce(func.sum(Workout.duration_seconds), 0)
        included_expression = func.count(Workout.id)
    else:  # pragma: no cover - DB constraint + validated API make this defensive only.
        raise ValueError(f"Unsupported goal kind: {goal.kind}")

    statement = (
        select(
            value_expression.label("progress_value"),
            included_expression.label("included_workout_count"),
        )
        .select_from(Workout)
        .join(Device, Workout.device_id == Device.id)
        .where(Device.user_id == goal.user_id)
    )
    if goal.activity_type is not None:
        statement = statement.where(Workout.activity_type == goal.activity_type)

    progress_value, included_workout_count = db.execute(statement).one()
    value = float(progress_value or 0.0)
    if unit is GoalTargetUnit.kilometers:
        value /= 1000
    elif unit is GoalTargetUnit.minutes:
        value /= 60

    return GoalProgressRead(
        value=value,
        unit=unit,
        included_workout_count=int(included_workout_count or 0),
    )
