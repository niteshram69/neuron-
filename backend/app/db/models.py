import uuid
from datetime import date, datetime, timezone

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.session import Base


def new_uuid() -> str:
    return str(uuid.uuid4())


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    """A Neuron account linked to one authenticated provider subject.

    ``id`` is an internal stable UUID.  ``subject`` is the provider-qualified
    identity (for example ``https://issuer.example|abc123``) and is never
    accepted from a production API request as a resource owner selector.
    """

    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    subject: Mapped[str] = mapped_column(String(512), unique=True, index=True)
    auth_provider: Mapped[str] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )

    devices: Mapped[list["Device"]] = relationship(back_populates="user")
    goals: Mapped[list["Goal"]] = relationship(back_populates="user")
    training_plans: Mapped[list["TrainingPlan"]] = relationship(back_populates="user")
    audit_events: Mapped[list["AuditEvent"]] = relationship(back_populates="user")


class Device(Base):
    __tablename__ = "devices"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), index=True
    )
    source: Mapped[str] = mapped_column(String(32), index=True)
    platform: Mapped[str] = mapped_column(String(32))
    manufacturer: Mapped[str | None] = mapped_column(String(80), nullable=True)
    model: Mapped[str | None] = mapped_column(String(120), nullable=True)
    capabilities: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    user: Mapped[User] = relationship(back_populates="devices")
    workouts: Mapped[list["Workout"]] = relationship(back_populates="device")


class WorkoutSyncState(Base):
    """One transactionally advanced workout-order counter per account.

    A timestamp cannot safely act as a cursor watermark: two independent
    writers can receive the same stored precision.  Ingestion advances this
    row with a database ``UPDATE`` in the same transaction that persists a
    workout.  The row lock therefore serializes sequence assignment and commit
    order for one account without coupling unrelated accounts.
    """

    __tablename__ = "workout_sync_states"
    __table_args__ = (
        CheckConstraint(
            "next_workout_sequence > 0",
            name="ck_workout_sync_states_next_sequence_positive",
        ),
    )

    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), primary_key=True
    )
    next_workout_sequence: Mapped[int] = mapped_column(BigInteger, default=1)


class Workout(Base):
    __tablename__ = "workouts"
    __table_args__ = (
        CheckConstraint("sync_sequence > 0", name="ck_workouts_sync_sequence_positive"),
        Index("ix_workouts_device_created_id", "device_id", "created_at", "id"),
        Index("ix_workouts_device_sync_sequence", "device_id", "sync_sequence"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id", ondelete="RESTRICT"), index=True)
    source: Mapped[str] = mapped_column(String(32), index=True)
    activity_type: Mapped[str] = mapped_column(String(32))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    ended_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Wall-clock session duration. It deliberately remains distinct from the
    # optional pause-excluded and explicit-pause values below so a companion
    # never has to guess timing from GPS samples.
    duration_seconds: Mapped[int] = mapped_column(Integer)
    moving_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    paused_duration_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    distance_meters: Mapped[float | None] = mapped_column(Float, nullable=True)
    timezone: Mapped[str] = mapped_column(String(64), default="UTC")
    raw_metadata: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    # This is assigned only by the transactional ingestion path. It is not a
    # client timestamp and is the companion pull cursor's durable ordering key.
    sync_sequence: Mapped[int] = mapped_column(BigInteger, nullable=False)

    device: Mapped[Device] = relationship(back_populates="workouts")
    samples: Mapped[list["WorkoutSample"]] = relationship(
        back_populates="workout", cascade="all, delete-orphan"
    )


class WorkoutSample(Base):
    __tablename__ = "workout_samples"
    __table_args__ = (UniqueConstraint("workout_id", "elapsed_seconds", name="uq_sample_elapsed"),)

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    workout_id: Mapped[str] = mapped_column(
        ForeignKey("workouts.id", ondelete="CASCADE"), index=True
    )
    elapsed_seconds: Mapped[int] = mapped_column(Integer)
    heart_rate_bpm: Mapped[int | None] = mapped_column(Integer, nullable=True)
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    accuracy_meters: Mapped[float | None] = mapped_column(Float, nullable=True)
    # True means this point begins a fresh trusted GPS component. Consumers
    # must not infer a route edge from the previous sample into this point.
    is_gps_reacquisition: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    workout: Mapped[Workout] = relationship(back_populates="samples")


class Goal(Base):
    """An account-owned, user-managed target.

    Goals deliberately store only the target definition.  Current progress is
    derived at read time from canonical workout facts, rather than accepting a
    client-supplied score or an inferred physiological metric.
    """

    __tablename__ = "goals"
    __table_args__ = (
        CheckConstraint("target_value > 0", name="ck_goals_target_value_positive"),
        CheckConstraint(
            "kind IN ('workout_count', 'distance', 'duration')",
            name="ck_goals_known_kind",
        ),
        CheckConstraint(
            "target_unit IN ('workouts', 'meters', 'kilometers', 'seconds', 'minutes')",
            name="ck_goals_known_target_unit",
        ),
        CheckConstraint(
            "status IN ('active', 'paused', 'completed', 'archived')",
            name="ck_goals_known_status",
        ),
        Index("ix_goals_user_status_updated", "user_id", "status", "updated_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), index=True
    )
    kind: Mapped[str] = mapped_column(String(32), index=True)
    title: Mapped[str] = mapped_column(String(120))
    target_value: Mapped[float] = mapped_column(Float)
    target_unit: Mapped[str] = mapped_column(String(24))
    activity_type: Mapped[str | None] = mapped_column(String(32), nullable=True)
    target_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    status: Mapped[str] = mapped_column(String(16), default="active", index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )

    user: Mapped[User] = relationship(back_populates="goals")


class TrainingPlan(Base):
    """A user-authored calendar container, not an automated coaching result.

    The plan intentionally captures a bounded schedule and optional link to a
    caller-owned goal. It never stores inferred readiness, physiology, or a
    generated prescription. Session targets are explicit user inputs.
    """

    __tablename__ = "training_plans"
    __table_args__ = (
        CheckConstraint("length(trim(title)) > 0", name="ck_training_plans_title_present"),
        CheckConstraint("start_date <= end_date", name="ck_training_plans_date_order"),
        CheckConstraint(
            "status IN ('draft', 'active', 'paused', 'completed', 'archived')",
            name="ck_training_plans_known_status",
        ),
        Index("ix_training_plans_user_status_updated", "user_id", "status", "updated_at"),
        Index("ix_training_plans_user_dates", "user_id", "start_date", "end_date"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), index=True
    )
    goal_id: Mapped[str | None] = mapped_column(
        ForeignKey("goals.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    title: Mapped[str] = mapped_column(String(120))
    status: Mapped[str] = mapped_column(String(16), default="draft", index=True)
    start_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date] = mapped_column(Date)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )

    user: Mapped[User] = relationship(back_populates="training_plans")
    goal: Mapped[Goal | None] = relationship()
    sessions: Mapped[list["PlannedSession"]] = relationship(
        back_populates="plan", cascade="all, delete-orphan"
    )


class PlannedSession(Base):
    """One explicit planned activity inside a user-owned training plan."""

    __tablename__ = "planned_sessions"
    __table_args__ = (
        CheckConstraint(
            "status IN ('planned', 'completed', 'skipped')",
            name="ck_planned_sessions_known_status",
        ),
        CheckConstraint(
            "target_duration_seconds IS NOT NULL OR target_distance_meters IS NOT NULL",
            name="ck_planned_sessions_has_target",
        ),
        CheckConstraint(
            "target_duration_seconds IS NULL OR target_duration_seconds > 0",
            name="ck_planned_sessions_duration_positive",
        ),
        CheckConstraint(
            "target_duration_seconds IS NULL OR target_duration_seconds <= 172800",
            name="ck_planned_sessions_duration_bounded",
        ),
        CheckConstraint(
            "target_distance_meters IS NULL OR target_distance_meters > 0",
            name="ck_planned_sessions_distance_positive",
        ),
        CheckConstraint(
            "target_distance_meters IS NULL OR target_distance_meters <= 2000000",
            name="ck_planned_sessions_distance_bounded",
        ),
        CheckConstraint(
            "activity_type IN ('running', 'walking', 'cycling', 'strength_training', 'other')",
            name="ck_planned_sessions_known_activity_type",
        ),
        CheckConstraint("length(trim(effort_label)) > 0", name="ck_planned_sessions_effort_present"),
        Index("ix_planned_sessions_plan_scheduled", "plan_id", "scheduled_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_uuid)
    plan_id: Mapped[str] = mapped_column(
        ForeignKey("training_plans.id", ondelete="CASCADE"), index=True
    )
    scheduled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    activity_type: Mapped[str] = mapped_column(String(32), index=True)
    target_duration_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    target_distance_meters: Mapped[float | None] = mapped_column(Float, nullable=True)
    effort_label: Mapped[str] = mapped_column(String(32))
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(16), default="planned", index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now
    )

    plan: Mapped[TrainingPlan] = relationship(back_populates="sessions")


class IngestionBatch(Base):
    __tablename__ = "ingestion_batches"
    __table_args__ = (
        UniqueConstraint("device_id", "sequence_number", name="uq_batch_device_sequence"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id", ondelete="RESTRICT"), index=True)
    sequence_number: Mapped[int] = mapped_column(Integer)
    request_fingerprint: Mapped[str | None] = mapped_column(String(64), nullable=True)
    outcome: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class AuditEvent(Base):
    """Minimal, privacy-aware audit trail for account-affecting API actions."""

    __tablename__ = "audit_events"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), index=True)
    action: Mapped[str] = mapped_column(String(64), index=True)
    resource_type: Mapped[str] = mapped_column(String(64))
    resource_id: Mapped[str] = mapped_column(String(64))
    event_metadata: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)

    user: Mapped[User] = relationship(back_populates="audit_events")


class SchemaRevision(Base):
    """Records idempotent in-app schema upgrades for local/dev deployments."""

    __tablename__ = "schema_revisions"

    revision: Mapped[str] = mapped_column(String(64), primary_key=True)
    applied_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
