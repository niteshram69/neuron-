"""Versioned Neuron HTTP API with server-enforced account ownership."""

from __future__ import annotations

from datetime import date, datetime, timezone
from enum import Enum

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import (
    Principal,
    get_optional_principal,
    legacy_development_principal,
    require_principal,
)
from app.core.config import Settings, get_settings
from app.db.models import Device, Goal, PlannedSession, TrainingPlan, User, Workout
from app.db.session import get_db
from app.schemas.contracts import (
    DeviceCreate,
    DeviceRead,
    GoalCreate,
    GoalKind,
    GoalRead,
    GoalTargetUnit,
    GoalUpdate,
    IngestionBatchInput,
    IngestionBatchReceipt,
    PlannedSessionCreate,
    PlannedSessionRead,
    PlannedSessionStatus,
    PlannedSessionUpdate,
    TrainingPlanCreate,
    TrainingPlanRead,
    TrainingPlanStatus,
    TrainingPlanUpdate,
    UserRead,
    WorkoutRead,
    WorkoutSyncPage,
    is_valid_goal_target_unit,
    validate_training_plan_date_range,
)
from app.services.accounts import (
    add_audit_event,
    find_user_for_principal,
    get_or_create_user_for_principal,
    get_owned_device_or_404,
)
from app.services.ingestion import get_workout_for_user, ingest_batch, list_workouts
from app.services.workout_sync import pull_workout_sync_page
from app.services.goals import calculate_goal_progress, get_owned_goal_or_404, list_goals_for_user
from app.services.training_plans import (
    ensure_session_capacity,
    get_owned_planned_session_or_404,
    get_owned_training_plan_or_404,
    list_planned_sessions_for_plan,
    list_training_plans_for_user,
    validate_plan_window_contains_existing_sessions,
    validate_session_within_plan,
)


router = APIRouter(prefix="/v1")

# Starlette renamed this symbolic constant across supported releases; the wire
# status is stable, and using the integer avoids importing a deprecated alias.
HTTP_UNPROCESSABLE_CONTENT = 422


def _workout_read(workout: Workout) -> WorkoutRead:
    return WorkoutRead(
        id=workout.id,
        device_id=workout.device_id,
        source=workout.source,
        activity_type=workout.activity_type,
        started_at=workout.started_at,
        ended_at=workout.ended_at,
        duration_seconds=workout.duration_seconds,
        moving_seconds=workout.moving_seconds,
        paused_duration_seconds=workout.paused_duration_seconds,
        distance_meters=workout.distance_meters,
        timezone=workout.timezone,
        sample_count=len(workout.samples),
        samples=workout.samples,
    )


def _goal_read(db: Session, goal: Goal) -> GoalRead:
    return GoalRead(
        id=goal.id,
        kind=goal.kind,
        title=goal.title,
        target_value=goal.target_value,
        target_unit=goal.target_unit,
        activity_type=goal.activity_type,
        target_date=goal.target_date,
        status=goal.status,
        created_at=goal.created_at,
        updated_at=goal.updated_at,
        current_progress=calculate_goal_progress(db, goal),
    )


def _training_plan_read(plan: TrainingPlan) -> TrainingPlanRead:
    return TrainingPlanRead(
        id=plan.id,
        goal_id=plan.goal_id,
        title=plan.title,
        status=plan.status,
        start_date=plan.start_date,
        end_date=plan.end_date,
        created_at=_utc_read_datetime(plan.created_at),
        updated_at=_utc_read_datetime(plan.updated_at),
    )


def _utc_read_datetime(value: datetime) -> datetime:
    """Make SQLite's offset-less UTC storage explicit on API responses."""

    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _planned_session_read(planned_session: PlannedSession) -> PlannedSessionRead:
    # SQLite stores ``DateTime(timezone=True)`` without its offset. The
    # planning contract canonicalizes values to UTC on input, so restore the
    # explicit UTC marker in read responses for a stable wire contract.
    return PlannedSessionRead(
        id=planned_session.id,
        plan_id=planned_session.plan_id,
        scheduled_at=_utc_read_datetime(planned_session.scheduled_at),
        activity_type=planned_session.activity_type,
        target_duration_seconds=planned_session.target_duration_seconds,
        target_distance_meters=planned_session.target_distance_meters,
        effort_label=planned_session.effort_label,
        notes=planned_session.notes,
        status=planned_session.status,
        created_at=_utc_read_datetime(planned_session.created_at),
        updated_at=_utc_read_datetime(planned_session.updated_at),
    )


def _database_value(value: object) -> object:
    """Persist enum-backed API fields as stable plain strings."""

    return value.value if isinstance(value, Enum) else value


def _legacy_access_is_enabled(settings: Settings) -> bool:
    return settings.auth_mode == "development" and settings.allow_legacy_anonymous_dev


def _authenticated_user_or_empty(db: Session, principal: Principal) -> User | None:
    """Do not create an account merely because someone tries to read data."""

    return find_user_for_principal(db, principal)


@router.get("/me", response_model=UserRead)
def get_me(
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> User:
    """Provision/read the authenticated caller's local Neuron account."""

    user = get_or_create_user_for_principal(db, principal)
    db.commit()
    db.refresh(user)
    return user


@router.post("/devices", response_model=DeviceRead, status_code=status.HTTP_201_CREATED)
def register_device(
    payload: DeviceCreate,
    principal: Principal | None = Depends(get_optional_principal),
    settings: Settings = Depends(get_settings),
    db: Session = Depends(get_db),
) -> Device:
    """Register a device for the current account.

    The optional ``user_id`` input belongs solely to the temporary development
    compatibility path. A bearer token always wins and determines ownership.
    """

    if principal is None:
        if payload.user_id is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="A bearer token is required to register a device.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        principal = legacy_development_principal(str(payload.user_id), settings)

    user = get_or_create_user_for_principal(db, principal)
    device = Device(
        user_id=user.id,
        source=payload.source.value,
        platform=payload.platform,
        manufacturer=payload.manufacturer,
        model=payload.model,
        capabilities=payload.capabilities,
    )
    db.add(device)
    db.flush()
    add_audit_event(
        db,
        user_id=user.id,
        action="device.registered",
        resource_type="device",
        resource_id=device.id,
        event_metadata={"source": device.source, "platform": device.platform},
    )
    db.commit()
    db.refresh(device)
    return device


@router.get("/devices", response_model=list[DeviceRead])
def get_devices(
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> list[Device]:
    user = _authenticated_user_or_empty(db, principal)
    if user is None:
        return []
    return list(
        db.scalars(
            select(Device)
            .where(Device.user_id == user.id)
            .where(Device.revoked_at.is_(None))
            .order_by(Device.created_at.desc())
        )
    )


@router.get("/goals", response_model=list[GoalRead])
def get_goals(
    limit: int = Query(default=50, ge=1, le=100),
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> list[GoalRead]:
    """List a bounded set of this account's goals and factual progress only."""

    user = _authenticated_user_or_empty(db, principal)
    if user is None:
        return []
    return [_goal_read(db, goal) for goal in list_goals_for_user(db, user_id=user.id, limit=limit)]


@router.post("/goals", response_model=GoalRead, status_code=status.HTTP_201_CREATED)
def create_goal(
    payload: GoalCreate,
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> GoalRead:
    """Create a target owned by the authenticated account.

    No progress field is accepted: all returned progress is recomputed from
    canonical account workouts and therefore remains explainable.
    """

    user = get_or_create_user_for_principal(db, principal)
    goal = Goal(
        user_id=user.id,
        kind=payload.kind.value,
        title=payload.title,
        target_value=payload.target_value,
        target_unit=payload.target_unit.value,
        activity_type=None if payload.activity_type is None else payload.activity_type.value,
        target_date=payload.target_date,
        status=payload.status.value,
    )
    db.add(goal)
    db.flush()
    add_audit_event(
        db,
        user_id=user.id,
        action="goal.created",
        resource_type="goal",
        resource_id=goal.id,
        event_metadata={"kind": goal.kind, "status": goal.status},
    )
    db.commit()
    db.refresh(goal)
    return _goal_read(db, goal)


@router.get("/goals/{goal_id}", response_model=GoalRead)
def get_goal(
    goal_id: str,
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> GoalRead:
    user = _authenticated_user_or_empty(db, principal)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Goal not found.")
    return _goal_read(db, get_owned_goal_or_404(db, goal_id, user_id=user.id))


@router.patch("/goals/{goal_id}", response_model=GoalRead)
def update_goal(
    goal_id: str,
    payload: GoalUpdate,
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> GoalRead:
    """Update a caller-owned goal without allowing owner/progress mutation."""

    user = _authenticated_user_or_empty(db, principal)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Goal not found.")
    goal = get_owned_goal_or_404(db, goal_id, user_id=user.id)
    changes = payload.model_dump(exclude_unset=True)

    kind = changes.get("kind", GoalKind(goal.kind))
    target_unit = changes.get("target_unit", GoalTargetUnit(goal.target_unit))
    if not is_valid_goal_target_unit(kind, target_unit):
        raise HTTPException(
            status_code=HTTP_UNPROCESSABLE_CONTENT,
            detail="target_unit is not valid for the selected goal kind.",
        )

    for field, value in changes.items():
        setattr(goal, field, _database_value(value))
    db.flush()
    add_audit_event(
        db,
        user_id=user.id,
        action="goal.updated",
        resource_type="goal",
        resource_id=goal.id,
        event_metadata={"changed_fields": sorted(changes), "status": goal.status},
    )
    db.commit()
    db.refresh(goal)
    return _goal_read(db, goal)


@router.get("/training-plans", response_model=list[TrainingPlanRead])
def get_training_plans(
    limit: int = Query(default=50, ge=1, le=100),
    plan_status: TrainingPlanStatus | None = Query(default=None, alias="status"),
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> list[TrainingPlanRead]:
    """List a bounded slice of the caller's account-owned training plans."""

    user = _authenticated_user_or_empty(db, principal)
    if user is None:
        return []
    return [
        _training_plan_read(plan)
        for plan in list_training_plans_for_user(
            db,
            user_id=user.id,
            limit=limit,
            status_filter=None if plan_status is None else plan_status.value,
        )
    ]


@router.post("/training-plans", response_model=TrainingPlanRead, status_code=status.HTTP_201_CREATED)
def create_training_plan(
    payload: TrainingPlanCreate,
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> TrainingPlanRead:
    """Create a bounded, explicit schedule for the authenticated account."""

    user = _authenticated_user_or_empty(db, principal)
    if user is None and payload.goal_id is not None:
        # A goal cannot belong to an account that has not yet been provisioned;
        # return the same opaque result without creating an account as a side
        # effect of a rejected cross-account link attempt.
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Goal not found.")
    if user is None:
        user = get_or_create_user_for_principal(db, principal)
    if payload.goal_id is not None:
        # A plain foreign key only proves the goal exists; this ownership check
        # prevents cross-account linking and avoids revealing another goal ID.
        get_owned_goal_or_404(db, str(payload.goal_id), user_id=user.id)

    plan = TrainingPlan(
        user_id=user.id,
        goal_id=None if payload.goal_id is None else str(payload.goal_id),
        title=payload.title,
        status=payload.status.value,
        start_date=payload.start_date,
        end_date=payload.end_date,
    )
    db.add(plan)
    db.flush()
    add_audit_event(
        db,
        user_id=user.id,
        action="training_plan.created",
        resource_type="training_plan",
        resource_id=plan.id,
        event_metadata={"status": plan.status, "has_linked_goal": plan.goal_id is not None},
    )
    db.commit()
    db.refresh(plan)
    return _training_plan_read(plan)


@router.get("/training-plans/{plan_id}", response_model=TrainingPlanRead)
def get_training_plan(
    plan_id: str,
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> TrainingPlanRead:
    user = _authenticated_user_or_empty(db, principal)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Training plan not found.")
    return _training_plan_read(get_owned_training_plan_or_404(db, plan_id, user_id=user.id))


@router.patch("/training-plans/{plan_id}", response_model=TrainingPlanRead)
def update_training_plan(
    plan_id: str,
    payload: TrainingPlanUpdate,
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> TrainingPlanRead:
    """Update only the caller's explicit plan fields and preserve its calendar."""

    user = _authenticated_user_or_empty(db, principal)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Training plan not found.")
    plan = get_owned_training_plan_or_404(db, plan_id, user_id=user.id)
    changes = payload.model_dump(exclude_unset=True)

    start_date = changes.get("start_date", plan.start_date)
    end_date = changes.get("end_date", plan.end_date)
    try:
        validate_training_plan_date_range(start_date, end_date)
    except ValueError as error:
        raise HTTPException(
            status_code=HTTP_UNPROCESSABLE_CONTENT,
            detail=str(error),
        ) from error

    if "goal_id" in changes and changes["goal_id"] is not None:
        get_owned_goal_or_404(db, str(changes["goal_id"]), user_id=user.id)
    if "start_date" in changes or "end_date" in changes:
        validate_plan_window_contains_existing_sessions(
            db,
            plan,
            start_date=start_date,
            end_date=end_date,
        )

    for field, value in changes.items():
        if field == "goal_id" and value is not None:
            value = str(value)
        setattr(plan, field, _database_value(value))
    db.flush()
    add_audit_event(
        db,
        user_id=user.id,
        action="training_plan.updated",
        resource_type="training_plan",
        resource_id=plan.id,
        event_metadata={"changed_fields": sorted(changes), "status": plan.status},
    )
    db.commit()
    db.refresh(plan)
    return _training_plan_read(plan)


@router.get("/training-plans/{plan_id}/sessions", response_model=list[PlannedSessionRead])
def get_planned_sessions(
    plan_id: str,
    limit: int = Query(default=50, ge=1, le=100),
    start_date: date | None = Query(default=None),
    end_date: date | None = Query(default=None),
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> list[PlannedSessionRead]:
    """List a bounded, chronologically sorted calendar slice for one owned plan."""

    user = _authenticated_user_or_empty(db, principal)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Training plan not found.")
    plan = get_owned_training_plan_or_404(db, plan_id, user_id=user.id)
    if start_date is not None and end_date is not None:
        try:
            validate_training_plan_date_range(start_date, end_date)
        except ValueError as error:
            raise HTTPException(
                status_code=HTTP_UNPROCESSABLE_CONTENT,
                detail=str(error),
            ) from error
    return [
        _planned_session_read(planned_session)
        for planned_session in list_planned_sessions_for_plan(
            db,
            plan_id=plan.id,
            limit=limit,
            start_date=start_date,
            end_date=end_date,
        )
    ]


@router.post(
    "/training-plans/{plan_id}/sessions",
    response_model=PlannedSessionRead,
    status_code=status.HTTP_201_CREATED,
)
def create_planned_session(
    plan_id: str,
    payload: PlannedSessionCreate,
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> PlannedSessionRead:
    """Add one explicit session without generating a schedule or prescription."""

    user = _authenticated_user_or_empty(db, principal)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Training plan not found.")
    plan = get_owned_training_plan_or_404(db, plan_id, user_id=user.id)
    ensure_session_capacity(db, plan_id=plan.id)
    validate_session_within_plan(plan, payload.scheduled_at)

    planned_session = PlannedSession(
        plan_id=plan.id,
        scheduled_at=payload.scheduled_at,
        activity_type=payload.activity_type.value,
        target_duration_seconds=payload.target_duration_seconds,
        target_distance_meters=payload.target_distance_meters,
        effort_label=payload.effort_label,
        notes=payload.notes,
        status=payload.status.value,
    )
    db.add(planned_session)
    db.flush()
    add_audit_event(
        db,
        user_id=user.id,
        action="planned_session.created",
        resource_type="planned_session",
        resource_id=planned_session.id,
        event_metadata={
            "plan_id": plan.id,
            "activity_type": planned_session.activity_type,
            "status": planned_session.status,
        },
    )
    db.commit()
    db.refresh(planned_session)
    return _planned_session_read(planned_session)


@router.patch(
    "/training-plans/{plan_id}/sessions/{session_id}", response_model=PlannedSessionRead
)
def update_planned_session(
    plan_id: str,
    session_id: str,
    payload: PlannedSessionUpdate,
    principal: Principal = Depends(require_principal),
    db: Session = Depends(get_db),
) -> PlannedSessionRead:
    """Update an explicit session while retaining plan and target invariants."""

    user = _authenticated_user_or_empty(db, principal)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Training plan not found.")
    plan = get_owned_training_plan_or_404(db, plan_id, user_id=user.id)
    planned_session = get_owned_planned_session_or_404(db, session_id, plan_id=plan.id)
    changes = payload.model_dump(exclude_unset=True)

    scheduled_at = changes.get("scheduled_at", planned_session.scheduled_at)
    validate_session_within_plan(plan, scheduled_at)
    target_duration_seconds = changes.get(
        "target_duration_seconds", planned_session.target_duration_seconds
    )
    target_distance_meters = changes.get(
        "target_distance_meters", planned_session.target_distance_meters
    )
    if target_duration_seconds is None and target_distance_meters is None:
        raise HTTPException(
            status_code=HTTP_UNPROCESSABLE_CONTENT,
            detail="a session requires target_duration_seconds or target_distance_meters.",
        )

    for field, value in changes.items():
        setattr(planned_session, field, _database_value(value))
    db.flush()
    add_audit_event(
        db,
        user_id=user.id,
        action="planned_session.updated",
        resource_type="planned_session",
        resource_id=planned_session.id,
        event_metadata={
            "plan_id": plan.id,
            "changed_fields": sorted(changes),
            "status": planned_session.status,
        },
    )
    db.commit()
    db.refresh(planned_session)
    return _planned_session_read(planned_session)


@router.post(
    "/ingestion/batches",
    response_model=IngestionBatchReceipt,
    status_code=status.HTTP_202_ACCEPTED,
)
def upload_batch(
    payload: IngestionBatchInput,
    principal: Principal | None = Depends(get_optional_principal),
    settings: Settings = Depends(get_settings),
    db: Session = Depends(get_db),
) -> IngestionBatchReceipt:
    if principal is None:
        if not _legacy_access_is_enabled(settings):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="A bearer token is required to upload workouts.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        # This preserves the original one-device local POC. It must never be
        # enabled outside a local development environment.
        device = db.get(Device, str(payload.device_id))
        if device is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Register the device before uploading a workout batch.",
            )
    else:
        user = _authenticated_user_or_empty(db, principal)
        if user is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Device not found.")
        device = get_owned_device_or_404(db, str(payload.device_id), user)

    return ingest_batch(db, payload, device=device)


@router.get("/sync/workouts", response_model=WorkoutSyncPage)
def pull_workouts_for_companion_sync(
    checkpoint: str | None = Query(default=None, max_length=512),
    limit: int = Query(default=10, ge=1, le=25),
    principal: Principal = Depends(require_principal),
    settings: Settings = Depends(get_settings),
    db: Session = Depends(get_db),
) -> WorkoutSyncPage:
    """Pull a bounded, account-owned workout snapshot for an opt-in companion.

    This endpoint intentionally has no anonymous development fallback. It is
    suitable for a future authenticated web/phone synchronization loop, while
    the standalone app remains fully local when no companion is configured.
    """

    user = _authenticated_user_or_empty(db, principal)
    if user is None:
        return WorkoutSyncPage(workouts=[], checkpoint=None, has_more=False)
    page = pull_workout_sync_page(
        db,
        user_id=user.id,
        checkpoint=checkpoint,
        checkpoint_secret=settings.sync_checkpoint_secret,
        limit=limit,
    )
    return WorkoutSyncPage(
        workouts=[_workout_read(workout) for workout in page.workouts],
        checkpoint=page.checkpoint,
        has_more=page.has_more,
    )


@router.get("/workouts", response_model=list[WorkoutRead])
def get_workouts(
    device_id: str | None = None,
    principal: Principal | None = Depends(get_optional_principal),
    settings: Settings = Depends(get_settings),
    db: Session = Depends(get_db),
) -> list[WorkoutRead]:
    if principal is None:
        if not _legacy_access_is_enabled(settings):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="A bearer token is required to list workouts.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        workouts = list_workouts(db, user_id=None, device_id=device_id)
    else:
        user = _authenticated_user_or_empty(db, principal)
        if user is None:
            return []
        if device_id is not None:
            get_owned_device_or_404(db, device_id, user)
        workouts = list_workouts(db, user_id=user.id, device_id=device_id)
    return [_workout_read(workout) for workout in workouts]


@router.get("/workouts/{workout_id}", response_model=WorkoutRead)
def get_workout(
    workout_id: str,
    principal: Principal | None = Depends(get_optional_principal),
    settings: Settings = Depends(get_settings),
    db: Session = Depends(get_db),
) -> WorkoutRead:
    if principal is None:
        if not _legacy_access_is_enabled(settings):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="A bearer token is required to read a workout.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        workout = get_workout_for_user(db, workout_id=workout_id, user_id=None)
    else:
        user = _authenticated_user_or_empty(db, principal)
        workout = (
            None
            if user is None
            else get_workout_for_user(db, workout_id=workout_id, user_id=user.id)
        )
    if workout is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workout not found.")
    return _workout_read(workout)
