import uuid
from datetime import date, datetime, timedelta, timezone
from enum import Enum
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, field_validator, model_validator


class WorkoutSource(str, Enum):
    mobile = "mobile"
    wear_os = "wear_os"
    zepp_os = "zepp_os"
    health_connect = "health_connect"
    healthkit = "healthkit"
    provider_import = "provider_import"


class ActivityType(str, Enum):
    running = "running"
    walking = "walking"
    cycling = "cycling"
    strength_training = "strength_training"
    other = "other"


class GoalKind(str, Enum):
    """Goal kinds backed by fields that already exist on canonical workouts."""

    workout_count = "workout_count"
    distance = "distance"
    duration = "duration"


class GoalTargetUnit(str, Enum):
    workouts = "workouts"
    meters = "meters"
    kilometers = "kilometers"
    seconds = "seconds"
    minutes = "minutes"


class GoalStatus(str, Enum):
    active = "active"
    paused = "paused"
    completed = "completed"
    archived = "archived"


class TrainingPlanStatus(str, Enum):
    """Explicit lifecycle labels selected by the account holder.

    The backend never changes these labels from completed workouts, dates, or
    any inferred performance/physiological signal.
    """

    draft = "draft"
    active = "active"
    paused = "paused"
    completed = "completed"
    archived = "archived"


class PlannedSessionStatus(str, Enum):
    planned = "planned"
    completed = "completed"
    skipped = "skipped"


_GOAL_UNITS_BY_KIND: dict[GoalKind, set[GoalTargetUnit]] = {
    GoalKind.workout_count: {GoalTargetUnit.workouts},
    GoalKind.distance: {GoalTargetUnit.meters, GoalTargetUnit.kilometers},
    GoalKind.duration: {GoalTargetUnit.seconds, GoalTargetUnit.minutes},
}


# A plan can cover a full season while keeping every list/update query and
# calendar invariant bounded. This is a product safety boundary, not a claim
# about physiology or a recommendation for how anyone should train.
MAX_TRAINING_PLAN_DAYS = 366


def is_valid_goal_target_unit(
    kind: GoalKind | str, target_unit: GoalTargetUnit | str
) -> bool:
    """Keep target units semantically tied to explicit workout facts."""

    try:
        normalized_kind = GoalKind(kind)
        normalized_unit = GoalTargetUnit(target_unit)
    except ValueError:
        return False
    return normalized_unit in _GOAL_UNITS_BY_KIND[normalized_kind]


def _normalize_goal_title(value: str) -> str:
    normalized = value.strip()
    if not normalized:
        raise ValueError("title must contain visible text")
    if any(ord(character) < 32 or ord(character) == 127 for character in normalized):
        raise ValueError("title cannot contain control characters")
    return normalized


def _normalize_short_label(value: str, *, field_name: str) -> str:
    normalized = value.strip()
    if not normalized:
        raise ValueError(f"{field_name} must contain visible text")
    if any(ord(character) < 32 or ord(character) == 127 for character in normalized):
        raise ValueError(f"{field_name} cannot contain control characters")
    return normalized


def _normalize_optional_notes(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    if not normalized:
        return None
    # Preserve ordinary line breaks/tabs in user-authored notes, but reject
    # invisible transport/control characters that make audits or rendering
    # ambiguous.
    if any(
        ord(character) < 32 and character not in {"\n", "\r", "\t"}
        or ord(character) == 127
        for character in normalized
    ):
        raise ValueError("notes cannot contain control characters")
    return normalized


def validate_training_plan_date_range(start_date: date, end_date: date) -> None:
    """Validate the bounded UTC calendar window used by a training plan."""

    if end_date < start_date:
        raise ValueError("end_date must be on or after start_date")
    if (end_date - start_date).days + 1 > MAX_TRAINING_PLAN_DAYS:
        raise ValueError(
            f"training plan date range cannot exceed {MAX_TRAINING_PLAN_DAYS} days"
        )


class StrictApiModel(BaseModel):
    """Reject unknown fields at trust boundaries instead of silently dropping them."""

    model_config = ConfigDict(extra="forbid")


class StrictIngestionModel(StrictApiModel):
    """Reject typos rather than silently dropping canonical workout fields.

    The transport-neutral JSON Schema declares ``additionalProperties: false``
    for canonical workout and sample objects. Pydantic otherwise ignores extra
    keys by default, which would make the HTTP API accept a payload that the
    shared contract rejects.
    """

    pass


class DeviceCreate(BaseModel):
    # Accepted only by the explicitly enabled local POC compatibility path.
    # Authenticated requests derive ownership from their bearer token instead.
    user_id: uuid.UUID | None = Field(
        default=None,
        json_schema_extra={"deprecated": True},
        description="Development-only legacy owner hint. Ignored when authenticated.",
    )
    source: WorkoutSource
    platform: str = Field(min_length=2, max_length=32)
    manufacturer: str | None = Field(default=None, max_length=80)
    model: str | None = Field(default=None, max_length=120)
    capabilities: dict[str, bool] = Field(default_factory=dict)


class DeviceRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_id: uuid.UUID
    source: WorkoutSource
    platform: str
    manufacturer: str | None
    model: str | None
    capabilities: dict[str, bool]
    created_at: datetime
    last_seen_at: datetime | None
    revoked_at: datetime | None


class UserRead(BaseModel):
    """The caller's Neuron account; provider subjects are intentionally omitted."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    created_at: datetime


class GoalCreate(StrictApiModel):
    """A user-owned target, deliberately limited to observable workout facts."""

    kind: GoalKind
    title: str = Field(min_length=1, max_length=120)
    target_value: FiniteFloat = Field(gt=0, le=10_000_000)
    target_unit: GoalTargetUnit
    activity_type: ActivityType | None = None
    target_date: date | None = None
    status: GoalStatus = GoalStatus.active

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str) -> str:
        return _normalize_goal_title(value)

    @model_validator(mode="after")
    def require_unit_for_goal_kind(self) -> "GoalCreate":
        if not is_valid_goal_target_unit(self.kind, self.target_unit):
            allowed = ", ".join(
                unit.value for unit in sorted(_GOAL_UNITS_BY_KIND[self.kind], key=lambda unit: unit.value)
            )
            raise ValueError(f"target_unit for {self.kind.value} must be one of: {allowed}")
        return self


class GoalUpdate(StrictApiModel):
    """Partial, user-managed updates; progress is intentionally not writable."""

    kind: GoalKind | None = None
    title: str | None = Field(default=None, min_length=1, max_length=120)
    target_value: FiniteFloat | None = Field(default=None, gt=0, le=10_000_000)
    target_unit: GoalTargetUnit | None = None
    activity_type: ActivityType | None = None
    target_date: date | None = None
    status: GoalStatus | None = None

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str | None) -> str | None:
        return None if value is None else _normalize_goal_title(value)

    @model_validator(mode="after")
    def require_at_least_one_field(self) -> "GoalUpdate":
        if not self.model_fields_set:
            raise ValueError("at least one goal field must be supplied")
        non_nullable_fields = {
            "kind",
            "title",
            "target_value",
            "target_unit",
            "status",
        }
        null_fields = [
            field
            for field in non_nullable_fields.intersection(self.model_fields_set)
            if getattr(self, field) is None
        ]
        if null_fields:
            raise ValueError(f"{', '.join(sorted(null_fields))} cannot be null")
        return self


class GoalProgressRead(BaseModel):
    """A deterministic aggregate of canonical workout fields only."""

    value: FiniteFloat = Field(ge=0)
    unit: GoalTargetUnit
    source: Literal["account_workout_facts"] = "account_workout_facts"
    included_workout_count: int = Field(ge=0)


class GoalRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    kind: GoalKind
    title: str
    target_value: FiniteFloat
    target_unit: GoalTargetUnit
    activity_type: ActivityType | None
    target_date: date | None
    status: GoalStatus
    created_at: datetime
    updated_at: datetime
    current_progress: GoalProgressRead | None = None


class TrainingPlanCreate(StrictApiModel):
    """A deterministic, account-authored schedule container."""

    title: str = Field(min_length=1, max_length=120)
    status: TrainingPlanStatus = TrainingPlanStatus.draft
    goal_id: uuid.UUID | None = None
    start_date: date
    end_date: date

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str) -> str:
        return _normalize_goal_title(value)

    @model_validator(mode="after")
    def validate_date_range(self) -> "TrainingPlanCreate":
        validate_training_plan_date_range(self.start_date, self.end_date)
        return self


class TrainingPlanUpdate(StrictApiModel):
    """Partial update with no owner mutation or implicit schedule generation."""

    title: str | None = Field(default=None, min_length=1, max_length=120)
    status: TrainingPlanStatus | None = None
    # Supplying null deliberately unlinks the plan from its goal.
    goal_id: uuid.UUID | None = None
    start_date: date | None = None
    end_date: date | None = None

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str | None) -> str | None:
        return None if value is None else _normalize_goal_title(value)

    @model_validator(mode="after")
    def require_fields_and_validate_complete_date_range(self) -> "TrainingPlanUpdate":
        if not self.model_fields_set:
            raise ValueError("at least one training plan field must be supplied")
        non_nullable_fields = {"title", "status", "start_date", "end_date"}
        null_fields = [
            field
            for field in non_nullable_fields.intersection(self.model_fields_set)
            if getattr(self, field) is None
        ]
        if null_fields:
            raise ValueError(f"{', '.join(sorted(null_fields))} cannot be null")
        if {"start_date", "end_date"}.issubset(self.model_fields_set):
            # The null check above proves both values are present here.
            validate_training_plan_date_range(self.start_date, self.end_date)  # type: ignore[arg-type]
        return self


class TrainingPlanRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    goal_id: uuid.UUID | None
    title: str
    status: TrainingPlanStatus
    start_date: date
    end_date: date
    created_at: datetime
    updated_at: datetime


class PlannedSessionCreate(StrictApiModel):
    """An explicit session target, never an inferred prescription."""

    scheduled_at: datetime
    activity_type: ActivityType
    target_duration_seconds: int | None = Field(default=None, gt=0, le=172800)
    target_distance_meters: FiniteFloat | None = Field(default=None, gt=0, le=2_000_000)
    effort_label: str = Field(min_length=1, max_length=32)
    notes: str | None = Field(default=None, max_length=1000)
    status: PlannedSessionStatus = PlannedSessionStatus.planned

    @field_validator("scheduled_at")
    @classmethod
    def require_timezone(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("scheduled_at must be timezone-aware")
        # Postgres normalizes ``timestamptz`` values and SQLite does not retain
        # offset metadata. Canonicalizing at the boundary makes both stores use
        # the same UTC calendar day for plan-window and list filters.
        return value.astimezone(timezone.utc)

    @field_validator("effort_label")
    @classmethod
    def normalize_effort_label(cls, value: str) -> str:
        return _normalize_short_label(value, field_name="effort_label")

    @field_validator("notes")
    @classmethod
    def normalize_notes(cls, value: str | None) -> str | None:
        return _normalize_optional_notes(value)

    @model_validator(mode="after")
    def require_target(self) -> "PlannedSessionCreate":
        if self.target_duration_seconds is None and self.target_distance_meters is None:
            raise ValueError("a session requires target_duration_seconds or target_distance_meters")
        return self


class PlannedSessionUpdate(StrictApiModel):
    scheduled_at: datetime | None = None
    activity_type: ActivityType | None = None
    # Explicit null clears one target only when another target remains after
    # the update. The route validates that cross-field invariant against the
    # persisted session.
    target_duration_seconds: int | None = Field(default=None, gt=0, le=172800)
    target_distance_meters: FiniteFloat | None = Field(default=None, gt=0, le=2_000_000)
    effort_label: str | None = Field(default=None, min_length=1, max_length=32)
    notes: str | None = Field(default=None, max_length=1000)
    status: PlannedSessionStatus | None = None

    @field_validator("scheduled_at")
    @classmethod
    def require_timezone(cls, value: datetime | None) -> datetime | None:
        if value is not None and (value.tzinfo is None or value.utcoffset() is None):
            raise ValueError("scheduled_at must be timezone-aware")
        return None if value is None else value.astimezone(timezone.utc)

    @field_validator("effort_label")
    @classmethod
    def normalize_effort_label(cls, value: str | None) -> str | None:
        return None if value is None else _normalize_short_label(value, field_name="effort_label")

    @field_validator("notes")
    @classmethod
    def normalize_notes(cls, value: str | None) -> str | None:
        return _normalize_optional_notes(value)

    @model_validator(mode="after")
    def require_at_least_one_field(self) -> "PlannedSessionUpdate":
        if not self.model_fields_set:
            raise ValueError("at least one planned session field must be supplied")
        non_nullable_fields = {"scheduled_at", "activity_type", "effort_label", "status"}
        null_fields = [
            field
            for field in non_nullable_fields.intersection(self.model_fields_set)
            if getattr(self, field) is None
        ]
        if null_fields:
            raise ValueError(f"{', '.join(sorted(null_fields))} cannot be null")
        return self


class PlannedSessionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    plan_id: uuid.UUID
    scheduled_at: datetime
    activity_type: ActivityType
    target_duration_seconds: int | None
    target_distance_meters: FiniteFloat | None
    effort_label: str
    notes: str | None
    status: PlannedSessionStatus
    created_at: datetime
    updated_at: datetime


class WorkoutSampleInput(StrictIngestionModel):
    elapsed_seconds: int = Field(ge=0)
    heart_rate_bpm: int | None = Field(default=None, ge=20, le=260)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    accuracy_meters: float | None = Field(default=None, ge=0, le=10000)
    # A true value is a boundary before this point, not a measurement of the
    # edge from the preceding sample. Omission remains the legacy continuous
    # route behavior.
    is_gps_reacquisition: bool = False

    @model_validator(mode="after")
    def require_coordinates_together(self) -> "WorkoutSampleInput":
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must be supplied together")
        return self


class WorkoutInput(StrictIngestionModel):
    schema_version: int = Field(default=1, ge=1, le=1)
    workout_id: uuid.UUID
    device_id: uuid.UUID
    source: WorkoutSource
    activity_type: ActivityType
    started_at: datetime
    # Wall-clock session duration, including intentional pauses.
    duration_seconds: int = Field(gt=0, le=172800)
    # Optional so legacy clients and persisted records remain valid. New
    # recorders preserve their pause-excluded active time rather than forcing a
    # companion to derive it from sparse GPS samples.
    moving_seconds: int | None = Field(default=None, ge=0, le=172800)
    paused_duration_seconds: int | None = Field(default=None, ge=0, le=172800)
    distance_meters: float | None = Field(default=None, ge=0, le=2_000_000)
    timezone: str = Field(default="UTC", min_length=1, max_length=64)
    samples: list[WorkoutSampleInput] = Field(default_factory=list, max_length=100_000)
    metadata: dict[str, str | int | float | bool | None] = Field(default_factory=dict)

    @field_validator("started_at")
    @classmethod
    def require_timezone(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("started_at must be timezone-aware")
        return value

    @field_validator("samples")
    @classmethod
    def require_strictly_increasing_sample_elapsed_seconds(
        cls, value: list[WorkoutSampleInput]
    ) -> list[WorkoutSampleInput]:
        previous_elapsed_seconds: int | None = None
        for sample in value:
            if (
                previous_elapsed_seconds is not None
                and sample.elapsed_seconds <= previous_elapsed_seconds
            ):
                raise ValueError("sample elapsed_seconds must be strictly increasing")
            previous_elapsed_seconds = sample.elapsed_seconds
        return value

    @model_validator(mode="after")
    def check_samples_fit_workout(self) -> "WorkoutInput":
        if any(sample.elapsed_seconds > self.duration_seconds for sample in self.samples):
            raise ValueError("sample elapsed time cannot exceed workout duration")
        if self.moving_seconds is not None and self.moving_seconds > self.duration_seconds:
            raise ValueError("moving_seconds cannot exceed wall workout duration")
        if (
            self.paused_duration_seconds is not None
            and self.paused_duration_seconds > self.duration_seconds
        ):
            raise ValueError("paused_duration_seconds cannot exceed wall workout duration")
        if (
            self.moving_seconds is not None
            and self.paused_duration_seconds is not None
            and self.moving_seconds + self.paused_duration_seconds > self.duration_seconds
        ):
            raise ValueError("moving_seconds plus paused_duration_seconds cannot exceed wall workout duration")
        return self

    @property
    def ended_at(self) -> datetime:
        return self.started_at + timedelta(seconds=self.duration_seconds)


class IngestionBatchInput(StrictIngestionModel):
    batch_id: uuid.UUID
    device_id: uuid.UUID
    sequence_number: int = Field(ge=0)
    workouts: list[WorkoutInput] = Field(min_length=1, max_length=25)

    @model_validator(mode="after")
    def same_device_and_unique_workouts(self) -> "IngestionBatchInput":
        if any(workout.device_id != self.device_id for workout in self.workouts):
            raise ValueError("every workout must belong to the batch device")
        identifiers = [workout.workout_id for workout in self.workouts]
        if len(identifiers) != len(set(identifiers)):
            raise ValueError("a batch cannot contain a workout more than once")
        return self


class WorkoutReceipt(BaseModel):
    workout_id: uuid.UUID
    status: str


class IngestionBatchReceipt(BaseModel):
    batch_id: uuid.UUID
    status: str
    workouts: list[WorkoutReceipt]


class WorkoutSampleRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    elapsed_seconds: int
    heart_rate_bpm: int | None
    latitude: float | None
    longitude: float | None
    accuracy_meters: float | None
    is_gps_reacquisition: bool


class WorkoutRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    device_id: uuid.UUID
    source: WorkoutSource
    activity_type: ActivityType
    started_at: datetime
    ended_at: datetime
    duration_seconds: int
    moving_seconds: int | None
    paused_duration_seconds: int | None
    distance_meters: float | None
    timezone: str
    sample_count: int
    samples: list[WorkoutSampleRead]


class WorkoutSyncPage(BaseModel):
    """A bounded, resumable pull page for an authenticated companion account."""

    workouts: list[WorkoutRead]
    checkpoint: str | None = Field(
        description=(
            "Opaque account-bound checkpoint. Persist it only after the local "
            "transaction for this page succeeds, then supply it on the next pull."
        )
    )
    has_more: bool
