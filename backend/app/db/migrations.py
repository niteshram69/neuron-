"""Small, idempotent schema upgrades for the local FastAPI deployment.

The production deployment should run these upgrades during a controlled deploy
and use PostgreSQL.  They intentionally never drop or rewrite workout data.
This is a lightweight migration mechanism while the project has a single
service; every applied revision is recorded in ``schema_revisions``.
"""

from __future__ import annotations

from collections.abc import Iterable

from sqlalchemy import Engine, Connection, func, inspect, insert, select, text, update

from app.db.models import (
    Device,
    Goal,
    IngestionBatch,
    PlannedSession,
    SchemaRevision,
    TrainingPlan,
    User,
    Workout,
    WorkoutSyncState,
)


AUTH_ISOLATION_REVISION = "20261009_01_auth_isolation"
GOALS_FOUNDATION_REVISION = "20261009_02_goals_foundation"
TRAINING_PLANNING_FOUNDATION_REVISION = "20261009_03_training_planning_foundation"
WORKOUT_SYNC_PULL_REVISION = "20261012_04_workout_sync_pull"
WORKOUT_SYNC_SEQUENCE_REVISION = "20261012_05_workout_sync_sequence"
WORKOUT_SYNC_FIDELITY_REVISION = "20261013_06_workout_sync_fidelity"


def _column_names(connection: Connection, table_name: str) -> set[str]:
    return {column["name"] for column in inspect(connection).get_columns(table_name)}


def _ensure_column(connection: Connection, table_name: str, name: str, sql_type: str) -> None:
    if name not in _column_names(connection, table_name):
        connection.execute(text(f"ALTER TABLE {table_name} ADD COLUMN {name} {sql_type}"))


def _foreign_key_names(connection: Connection, table_name: str) -> set[str | None]:
    return {foreign_key.get("name") for foreign_key in inspect(connection).get_foreign_keys(table_name)}


def _ensure_postgres_foreign_keys(connection: Connection) -> None:
    """Backfill missing FK constraints for databases created by the POC schema.

    SQLite cannot add a foreign key to an existing table without rebuilding it;
    its legacy upgrade remains non-destructive and the application still checks
    ownership. Fresh SQLite databases and all fresh PostgreSQL databases use
    the constraints from the SQLAlchemy models.
    """

    if connection.dialect.name != "postgresql":
        return

    statements = {
        "devices": (
            "fk_devices_user",
            "ALTER TABLE devices ADD CONSTRAINT fk_devices_user "
            "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT",
        ),
        "workouts": (
            "fk_workouts_device",
            "ALTER TABLE workouts ADD CONSTRAINT fk_workouts_device "
            "FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE RESTRICT",
        ),
        "ingestion_batches": (
            "fk_batches_device",
            "ALTER TABLE ingestion_batches ADD CONSTRAINT fk_batches_device "
            "FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE RESTRICT",
        ),
    }
    for table_name, (constraint_name, statement) in statements.items():
        if constraint_name not in _foreign_key_names(connection, table_name):
            connection.execute(text(statement))


def _has_sequence_constraint(connection: Connection) -> bool:
    inspector = inspect(connection)
    unique_constraints = inspector.get_unique_constraints("ingestion_batches")
    indexes = inspector.get_indexes("ingestion_batches")
    names = {constraint.get("name") for constraint in unique_constraints}
    names.update(index.get("name") for index in indexes if index.get("unique"))
    return "uq_batch_device_sequence" in names


def _ensure_unique_batch_sequence(connection: Connection) -> None:
    if _has_sequence_constraint(connection):
        return

    duplicate = connection.execute(
        select(IngestionBatch.device_id, IngestionBatch.sequence_number)
        .group_by(IngestionBatch.device_id, IngestionBatch.sequence_number)
        .having(func.count(IngestionBatch.id) > 1)
        .limit(1)
    ).first()
    if duplicate is not None:
        raise RuntimeError(
            "Cannot add the ingestion batch sequence constraint while duplicate "
            "(device_id, sequence_number) records exist. Resolve the duplicate data first."
        )
    connection.execute(
        text(
            "CREATE UNIQUE INDEX uq_batch_device_sequence "
            "ON ingestion_batches (device_id, sequence_number)"
        )
    )


def _legacy_device_user_ids(connection: Connection) -> Iterable[str]:
    statement = (
        select(Device.user_id)
        .outerjoin(User, User.id == Device.user_id)
        .where(User.id.is_(None))
        .distinct()
    )
    return connection.execute(statement).scalars().all()


def _bootstrap_legacy_users(connection: Connection) -> None:
    legacy_user_ids = list(_legacy_device_user_ids(connection))
    if not legacy_user_ids:
        return
    connection.execute(
        insert(User),
        [
            {
                "id": user_id,
                "subject": f"development|{user_id}",
                "auth_provider": "development",
            }
            for user_id in legacy_user_ids
        ],
    )


def _revision_is_applied(connection: Connection, revision: str) -> bool:
    return (
        connection.execute(
            select(SchemaRevision.revision).where(SchemaRevision.revision == revision)
        ).scalar_one_or_none()
        is not None
    )


def _apply_auth_isolation_upgrade(connection: Connection) -> None:
    timestamp_type = (
        "TIMESTAMP WITH TIME ZONE" if connection.dialect.name == "postgresql" else "DATETIME"
    )
    _ensure_column(connection, "devices", "last_seen_at", timestamp_type)
    _ensure_column(connection, "devices", "revoked_at", timestamp_type)
    _ensure_column(connection, "ingestion_batches", "request_fingerprint", "VARCHAR(64)")
    _bootstrap_legacy_users(connection)
    _ensure_postgres_foreign_keys(connection)
    _ensure_unique_batch_sequence(connection)
    connection.execute(insert(SchemaRevision).values(revision=AUTH_ISOLATION_REVISION))


def _apply_goals_foundation_upgrade(connection: Connection) -> None:
    """Create the independent account-owned goals table when it is absent.

    ``create_schema`` calls metadata creation before this upgrade. Calling the
    table's ``checkfirst`` creation here also makes the revision safe for an
    existing deployment whose schema was created before the Goal model landed.
    No workout rows are rewritten and current progress remains a read-time
    derivation from those canonical rows.
    """

    Goal.__table__.create(bind=connection, checkfirst=True)
    connection.execute(insert(SchemaRevision).values(revision=GOALS_FOUNDATION_REVISION))


def _apply_training_planning_foundation_upgrade(connection: Connection) -> None:
    """Create account-owned plan and session tables without rewriting facts.

    The linked-goal ownership invariant is intentionally checked at the API
    boundary because a normal foreign key can prove that a goal exists but
    cannot prove it belongs to the same account as the plan. Sessions are
    nested under a plan and cascade only if a future explicit plan deletion is
    introduced; this revision itself never removes data.
    """

    TrainingPlan.__table__.create(bind=connection, checkfirst=True)
    PlannedSession.__table__.create(bind=connection, checkfirst=True)
    connection.execute(
        insert(SchemaRevision).values(revision=TRAINING_PLANNING_FOUNDATION_REVISION)
    )


def _apply_workout_sync_pull_upgrade(connection: Connection) -> None:
    """Preserve the original timestamp index from the first pull revision.

    The follow-up sequence revision below is the current cursor ordering. This
    index remains harmless for canonical record-time reads and lets databases
    that applied the first pull revision upgrade additively without dropping
    anything.
    """

    connection.execute(
        text(
            "CREATE INDEX IF NOT EXISTS ix_workouts_device_created_id "
            "ON workouts (device_id, created_at, id)"
        )
    )
    connection.execute(insert(SchemaRevision).values(revision=WORKOUT_SYNC_PULL_REVISION))


def _apply_workout_sync_sequence_upgrade(connection: Connection) -> None:
    """Replace timestamp cursor ordering with a durable account sequence.

    ``created_at`` is retained as canonical record metadata, but timestamps
    can tie after database precision normalization or concurrent writes. This
    additive migration backfills a deterministic per-account sequence for
    existing rows, creates each account's reservation state, and indexes the
    new cursor scan. New ingestion transactions advance the state atomically
    before storing their workouts.
    """

    _ensure_column(connection, "workouts", "sync_sequence", "BIGINT")
    WorkoutSyncState.__table__.create(bind=connection, checkfirst=True)

    # Preserve any previously assigned values if an interrupted development
    # upgrade is being repaired, then deterministically fill only null legacy
    # rows. Normal upgrades execute in one transaction and start with all
    # legacy rows null.
    next_sequence_by_user: dict[str, int] = {}
    for user_id, sync_sequence in connection.execute(
        select(Device.user_id, Workout.sync_sequence)
        .join(Workout, Workout.device_id == Device.id)
        .where(Workout.sync_sequence.is_not(None))
    ):
        next_sequence_by_user[user_id] = max(
            next_sequence_by_user.get(user_id, 1), int(sync_sequence) + 1
        )

    for workout_id, user_id in connection.execute(
        select(Workout.id, Device.user_id)
        .join(Device, Workout.device_id == Device.id)
        .where(Workout.sync_sequence.is_(None))
        .order_by(Device.user_id.asc(), Workout.created_at.asc(), Workout.id.asc())
    ):
        next_sequence = next_sequence_by_user.get(user_id, 1)
        connection.execute(
            update(Workout)
            .where(Workout.id == workout_id)
            .values(sync_sequence=next_sequence)
        )
        next_sequence_by_user[user_id] = next_sequence + 1

    existing_state_next = dict(
        connection.execute(
            select(
                WorkoutSyncState.user_id,
                WorkoutSyncState.next_workout_sequence,
            )
        ).all()
    )
    for user_id in connection.execute(select(User.id)).scalars():
        next_sequence = next_sequence_by_user.get(user_id, 1)
        existing_next_sequence = existing_state_next.get(user_id)
        if existing_next_sequence is None:
            connection.execute(
                insert(WorkoutSyncState).values(
                    user_id=user_id,
                    next_workout_sequence=next_sequence,
                )
            )
        elif existing_next_sequence < next_sequence:
            connection.execute(
                update(WorkoutSyncState)
                .where(WorkoutSyncState.user_id == user_id)
                .values(next_workout_sequence=next_sequence)
            )

    if connection.dialect.name == "postgresql":
        connection.execute(
            text("ALTER TABLE workouts ALTER COLUMN sync_sequence SET NOT NULL")
        )
    connection.execute(
        text(
            "CREATE INDEX IF NOT EXISTS ix_workouts_device_sync_sequence "
            "ON workouts (device_id, sync_sequence)"
        )
    )
    connection.execute(insert(SchemaRevision).values(revision=WORKOUT_SYNC_SEQUENCE_REVISION))


def _apply_workout_sync_fidelity_upgrade(connection: Connection) -> None:
    """Add timing and GPS-boundary lineage without rewriting legacy facts.

    Existing recordings did not retain a trustworthy moving/pause split, so
    these values intentionally remain NULL rather than being backfilled from
    wall duration. Consumers can use their documented legacy fallback. GPS
    boundary lineage defaults to false because legacy samples had no explicit
    rejected-jump/reacquisition marker.
    """

    _ensure_column(connection, "workouts", "moving_seconds", "INTEGER")
    _ensure_column(connection, "workouts", "paused_duration_seconds", "INTEGER")
    _ensure_column(
        connection,
        "workout_samples",
        "is_gps_reacquisition",
        "BOOLEAN NOT NULL DEFAULT FALSE",
    )
    connection.execute(insert(SchemaRevision).values(revision=WORKOUT_SYNC_FIDELITY_REVISION))


def apply_schema_upgrades(engine: Engine) -> None:
    """Apply non-destructive revisions after ``Base.metadata.create_all``.

    Every revision runs in one transaction, so an interrupted startup cannot
    mark a partial upgrade as complete. Revisions are intentionally evaluated
    independently: a database upgraded before a later revision still receives
    the later work instead of returning after the first known revision.
    """

    with engine.begin() as connection:
        if not _revision_is_applied(connection, AUTH_ISOLATION_REVISION):
            _apply_auth_isolation_upgrade(connection)
        if not _revision_is_applied(connection, GOALS_FOUNDATION_REVISION):
            _apply_goals_foundation_upgrade(connection)
        if not _revision_is_applied(connection, TRAINING_PLANNING_FOUNDATION_REVISION):
            _apply_training_planning_foundation_upgrade(connection)
        if not _revision_is_applied(connection, WORKOUT_SYNC_PULL_REVISION):
            _apply_workout_sync_pull_upgrade(connection)
        if not _revision_is_applied(connection, WORKOUT_SYNC_SEQUENCE_REVISION):
            _apply_workout_sync_sequence_upgrade(connection)
        if not _revision_is_applied(connection, WORKOUT_SYNC_FIDELITY_REVISION):
            _apply_workout_sync_fidelity_upgrade(connection)
