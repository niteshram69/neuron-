import asyncio
import uuid
from collections.abc import AsyncGenerator, Generator
from datetime import date, datetime, timezone

import anyio.to_thread
import httpx
import pytest
from fastapi import HTTPException, Request
from sqlalchemy import create_engine, func, inspect, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.api.routes import (
    create_planned_session,
    create_goal,
    create_training_plan,
    get_goal,
    get_goals,
    get_planned_sessions,
    get_training_plan,
    get_training_plans,
    get_workout,
    get_workouts,
    pull_workouts_for_companion_sync,
    register_device,
    update_planned_session,
    update_goal,
    update_training_plan,
    upload_batch,
)
from app.core.auth import Principal, get_optional_principal, require_principal
from app.core.config import Settings, get_settings
from app.db.migrations import (
    AUTH_ISOLATION_REVISION,
    GOALS_FOUNDATION_REVISION,
    TRAINING_PLANNING_FOUNDATION_REVISION,
    WORKOUT_SYNC_FIDELITY_REVISION,
    WORKOUT_SYNC_PULL_REVISION,
    WORKOUT_SYNC_SEQUENCE_REVISION,
    apply_schema_upgrades,
)
from app.db.models import AuditEvent, IngestionBatch, User, Workout
from app.db.session import Base, get_db
from app.main import app
from app.schemas.contracts import (
    DeviceCreate,
    GoalCreate,
    GoalUpdate,
    IngestionBatchInput,
    PlannedSessionCreate,
    PlannedSessionUpdate,
    TrainingPlanCreate,
    TrainingPlanUpdate,
)


@pytest.fixture()
def database(tmp_path) -> Generator[Session, None, None]:
    engine = create_engine(
        f"sqlite:///{tmp_path / 'neuron-test.db'}",
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine, autocommit=False, autoflush=False)
    db = session_factory()
    try:
        yield db
    finally:
        db.close()
        Base.metadata.drop_all(engine)
        engine.dispose()


def _settings() -> Settings:
    return Settings(environment="test", auth_mode="development", allow_legacy_anonymous_dev=True)


def _principal(name: str) -> Principal:
    return Principal(subject=f"development|{name}", provider="development")


def _register_device(db: Session, name: str, source: str = "mobile"):
    return register_device(
        DeviceCreate(source=source, platform="android", manufacturer="Google", model="Pixel"),
        _principal(name),
        _settings(),
        db,
    )


def _batch(
    device_id: str,
    *,
    sequence_number: int = 1,
    batch_id: str | None = None,
    workout_id: str | None = None,
) -> IngestionBatchInput:
    return IngestionBatchInput.model_validate(
        {
            "batch_id": batch_id or str(uuid.uuid4()),
            "device_id": device_id,
            "sequence_number": sequence_number,
            "workouts": [
                {
                    "workout_id": workout_id or str(uuid.uuid4()),
                    "device_id": device_id,
                    "source": "mobile",
                    "activity_type": "running",
                    "started_at": "2026-10-09T06:30:00Z",
                    "duration_seconds": 1800,
                    "distance_meters": 5000,
                    "samples": [
                        {
                            "elapsed_seconds": 5,
                            "heart_rate_bpm": 124,
                            "latitude": 12.9716,
                            "longitude": 77.5946,
                            "accuracy_meters": 6,
                        }
                    ],
                }
            ],
        }
    )


@pytest.fixture()
def api_request(database: Session, monkeypatch: pytest.MonkeyPatch):
    """Make HTTP requests against the app with the test database injected.

    The installed Starlette/httpx combination does not support ``TestClient``;
    ``ASGITransport`` exercises FastAPI's normal request validation without
    booting a network server or its production database lifespan.
    """

    async def override_db() -> AsyncGenerator[Session, None]:
        yield database

    async def override_settings() -> Settings:
        return _settings()

    async def override_optional_principal(request: Request) -> Principal | None:
        authorization = request.headers.get("authorization")
        if authorization is None:
            return None
        scheme, separator, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not separator or not token.startswith("dev:"):
            raise HTTPException(status_code=401, detail="A valid bearer token is required.")
        subject = token.removeprefix("dev:").strip()
        if not subject:
            raise HTTPException(status_code=401, detail="Token subject is invalid.")
        return _principal(subject)

    async def override_required_principal(request: Request) -> Principal:
        principal = await override_optional_principal(request)
        if principal is None:
            raise HTTPException(
                status_code=401,
                detail="A valid bearer token is required.",
                headers={"WWW-Authenticate": "Bearer"},
            )
        return principal

    async def run_sync_in_test(func, *args, **_kwargs):
        """Use stdlib worker threads in this sandbox-only ASGI test fixture.

        The current runner deadlocks AnyIO's own worker queue even for a
        no-op synchronous FastAPI endpoint. ``asyncio.to_thread`` has the
        same execution shape for these sequential request tests, while the
        deployed app retains normal AnyIO behavior.
        """

        return await asyncio.to_thread(func, *args)

    previous_overrides = dict(app.dependency_overrides)
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_settings] = override_settings
    app.dependency_overrides[get_optional_principal] = override_optional_principal
    app.dependency_overrides[require_principal] = override_required_principal
    monkeypatch.setattr(anyio.to_thread, "run_sync", run_sync_in_test)

    def request(
        method: str,
        path: str,
        *,
        token: str | None = None,
        payload: dict | None = None,
        params: dict[str, str | int] | None = None,
    ) -> httpx.Response:
        async def send() -> httpx.Response:
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://neuron.test"
            ) as client:
                headers = {} if token is None else {"Authorization": token}
                return await client.request(
                    method,
                    path,
                    json=payload,
                    params=params,
                    headers=headers,
                )

        return asyncio.run(send())

    try:
        yield request
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous_overrides)


@pytest.fixture()
def post_api(api_request):
    def post(path: str, payload: dict, *, token: str) -> httpx.Response:
        return api_request("POST", path, token=token, payload=payload)

    return post


def test_authenticated_user_isolation_and_idempotent_sync(database: Session) -> None:
    alice = _principal("alice")
    bob = _principal("bob")
    alice_device = _register_device(database, "alice")
    _register_device(database, "bob")

    batch = _batch(alice_device.id)
    first_upload = upload_batch(batch, alice, _settings(), database)
    assert first_upload.workouts[0].status == "accepted"

    retry_upload = upload_batch(batch, alice, _settings(), database)
    assert retry_upload == first_upload

    alice_workouts = get_workouts(None, alice, _settings(), database)
    assert len(alice_workouts) == 1
    assert alice_workouts[0].sample_count == 1
    assert alice_workouts[0].samples[0].heart_rate_bpm == 124

    assert get_workouts(None, bob, _settings(), database) == []

    with pytest.raises(HTTPException) as read_error:
        get_workout(str(alice_workouts[0].id), bob, _settings(), database)
    assert read_error.value.status_code == 404

    with pytest.raises(HTTPException) as upload_error:
        upload_batch(_batch(alice_device.id, sequence_number=2), bob, _settings(), database)
    assert upload_error.value.status_code == 404


def test_ingestion_preserves_pause_timing_and_gps_reacquisition_lineage(
    database: Session,
) -> None:
    principal = _principal("alice")
    device = _register_device(database, "alice")
    payload = _batch(device.id).model_dump(mode="json")
    workout = payload["workouts"][0]
    workout.update(
        {
            "duration_seconds": 1800,
            "moving_seconds": 1200,
            "paused_duration_seconds": 600,
            "samples": [
                {
                    "elapsed_seconds": 5,
                    "latitude": 12.9716,
                    "longitude": 77.5946,
                    "is_gps_reacquisition": False,
                },
                {
                    "elapsed_seconds": 605,
                    "latitude": 12.9816,
                    "longitude": 77.6046,
                    "is_gps_reacquisition": True,
                },
            ],
        }
    )

    # Omitted values remain valid for older app versions; only new uploaders
    # send an authoritative pause ledger.
    assert _batch(device.id).workouts[0].moving_seconds is None
    assert _batch(device.id).workouts[0].paused_duration_seconds is None

    upload_batch(IngestionBatchInput.model_validate(payload), principal, _settings(), database)
    read = get_workouts(None, principal, _settings(), database)

    assert len(read) == 1
    assert read[0].duration_seconds == 1800
    assert read[0].moving_seconds == 1200
    assert read[0].paused_duration_seconds == 600
    assert [sample.is_gps_reacquisition for sample in read[0].samples] == [False, True]

    # The bounded companion pull projection must carry the same facts, rather
    # than recreating timing or discarding the route component boundary.
    synced = pull_workouts_for_companion_sync(
        checkpoint=None,
        limit=1,
        principal=principal,
        settings=_settings(),
        db=database,
    )
    assert synced.workouts[0].moving_seconds == 1200
    assert synced.workouts[0].paused_duration_seconds == 600
    assert synced.workouts[0].samples[1].is_gps_reacquisition is True


def test_authenticated_workout_sync_is_bounded_resumable_and_account_scoped(
    database: Session,
) -> None:
    alice = _principal("alice")
    bob = _principal("bob")
    alice_device = _register_device(database, "alice")
    bob_device = _register_device(database, "bob")

    initial_batches = [
        _batch(alice_device.id, sequence_number=sequence_number)
        for sequence_number in range(1, 4)
    ]
    for batch in initial_batches:
        # Raw metadata is retained for the account's canonical record but is
        # deliberately not exposed by the companion pull projection.
        batch.workouts[0].metadata = {"private_client_label": "do-not-export"}
    for batch in initial_batches:
        upload_batch(batch, alice, _settings(), database)
    initial_workout_ids = {str(batch.workouts[0].workout_id) for batch in initial_batches}

    bob_batch = _batch(bob_device.id)
    upload_batch(bob_batch, bob, _settings(), database)

    first_page = pull_workouts_for_companion_sync(
        checkpoint=None,
        limit=2,
        principal=alice,
        settings=_settings(),
        db=database,
    )
    first_ids = {str(workout.id) for workout in first_page.workouts}
    assert len(first_ids) == 2
    assert first_ids.issubset(initial_workout_ids)
    assert all(not hasattr(workout, "metadata") for workout in first_page.workouts)
    assert first_page.has_more is True
    assert isinstance(first_page.checkpoint, str)

    # This arrives after Alice's first snapshot has started. It must not move
    # into its remaining page, then must appear on the next pull checkpoint.
    later_batch = _batch(alice_device.id, sequence_number=4)
    upload_batch(later_batch, alice, _settings(), database)
    later_workout_id = str(later_batch.workouts[0].workout_id)

    second_page = pull_workouts_for_companion_sync(
        checkpoint=first_page.checkpoint,
        limit=2,
        principal=alice,
        settings=_settings(),
        db=database,
    )
    second_ids = {str(workout.id) for workout in second_page.workouts}
    assert first_ids | second_ids == initial_workout_ids
    assert later_workout_id not in second_ids
    assert second_page.has_more is False

    third_page = pull_workouts_for_companion_sync(
        checkpoint=second_page.checkpoint,
        limit=10,
        principal=alice,
        settings=_settings(),
        db=database,
    )
    assert [str(workout.id) for workout in third_page.workouts] == [later_workout_id]
    assert third_page.has_more is False

    bob_page = pull_workouts_for_companion_sync(
        checkpoint=None,
        limit=2,
        principal=bob,
        settings=_settings(),
        db=database,
    )
    assert [str(workout.id) for workout in bob_page.workouts] == [
        str(bob_batch.workouts[0].workout_id)
    ]

    # A checkpoint is both account-bound and server-signed. Both a foreign
    # checkpoint and a changed signature fail generically before a query.
    with pytest.raises(HTTPException) as foreign_checkpoint:
        pull_workouts_for_companion_sync(
            checkpoint=bob_page.checkpoint,
            limit=2,
            principal=alice,
            settings=_settings(),
            db=database,
        )
    assert foreign_checkpoint.value.status_code == 400
    assert foreign_checkpoint.value.detail == "Invalid workout sync checkpoint."

    payload_segment, signature_segment = first_page.checkpoint.split(".")
    changed_first_character = "A" if signature_segment[0] != "A" else "B"
    tampered_checkpoint = f"{payload_segment}.{changed_first_character}{signature_segment[1:]}"
    with pytest.raises(HTTPException) as tampered_checkpoint_error:
        pull_workouts_for_companion_sync(
            checkpoint=tampered_checkpoint,
            limit=2,
            principal=alice,
            settings=_settings(),
            db=database,
        )
    assert tampered_checkpoint_error.value.status_code == 400
    assert tampered_checkpoint_error.value.detail == "Invalid workout sync checkpoint."

    with pytest.raises(HTTPException) as unauthenticated:
        require_principal(None)
    assert unauthenticated.value.status_code == 401

    sync_parameters = app.openapi()["paths"]["/v1/sync/workouts"]["get"]["parameters"]
    limit_schema = next(item["schema"] for item in sync_parameters if item["name"] == "limit")
    assert limit_schema["minimum"] == 1
    assert limit_schema["maximum"] == 25
    assert limit_schema["default"] == 10


def test_workout_sync_cursor_survives_tied_timestamps_and_reverse_uuid(
    database: Session,
) -> None:
    """A later write must not disappear merely because stored times tie.

    The later UUID deliberately sorts below the first returned UUID. The old
    ``(created_at, id)`` seek predicate would therefore omit it forever once
    the cursor advanced past that first row.
    """

    alice = _principal("alice")
    device = _register_device(database, "alice")
    first_id = "ffffffff-ffff-ffff-ffff-fffffffffff0"
    second_id = "ffffffff-ffff-ffff-ffff-fffffffffff1"
    later_id = "00000000-0000-0000-0000-000000000001"
    tied_timestamp = datetime(2026, 10, 12, 8, 0, tzinfo=timezone.utc)

    for sequence_number, workout_id in ((1, first_id), (2, second_id)):
        upload_batch(
            _batch(
                device.id,
                sequence_number=sequence_number,
                workout_id=workout_id,
            ),
            alice,
            _settings(),
            database,
        )
        database.get(Workout, workout_id).created_at = tied_timestamp
        database.commit()

    first_page = pull_workouts_for_companion_sync(
        checkpoint=None,
        limit=1,
        principal=alice,
        settings=_settings(),
        db=database,
    )
    assert [str(workout.id) for workout in first_page.workouts] == [first_id]
    assert first_page.has_more is True

    # Simulate a concurrent/precision-tied persistence after the snapshot has
    # begun. It has a lexically lower UUID than the page's terminal row.
    assert later_id < first_id
    upload_batch(
        _batch(device.id, sequence_number=3, workout_id=later_id),
        alice,
        _settings(),
        database,
    )
    database.get(Workout, later_id).created_at = tied_timestamp
    database.commit()

    second_page = pull_workouts_for_companion_sync(
        checkpoint=first_page.checkpoint,
        limit=1,
        principal=alice,
        settings=_settings(),
        db=database,
    )
    assert [str(workout.id) for workout in second_page.workouts] == [second_id]
    assert second_page.has_more is False

    next_pull = pull_workouts_for_companion_sync(
        checkpoint=second_page.checkpoint,
        limit=1,
        principal=alice,
        settings=_settings(),
        db=database,
    )
    assert [str(workout.id) for workout in next_pull.workouts] == [later_id]
    assert next_pull.has_more is False
    assert [
        database.get(Workout, workout_id).sync_sequence
        for workout_id in (first_id, second_id, later_id)
    ] == [1, 2, 3]


def test_production_requires_a_unique_sync_checkpoint_secret() -> None:
    production_settings = {
        "environment": "production",
        "auth_mode": "oidc",
        "allow_legacy_anonymous_dev": False,
        "oidc_issuer": "https://issuer.example/",
        "oidc_audience": "neuron-api",
        "oidc_jwks_url": "https://issuer.example/.well-known/jwks.json",
    }
    with pytest.raises(ValueError, match="SYNC_CHECKPOINT_SECRET"):
        Settings(**production_settings)

    configured = Settings(
        **production_settings,
        sync_checkpoint_secret="f8c4a170ccd25f0cb0d51d8b8cbdd5cf489b90309f5e8e2edac3711d10ad89d0",
    )
    assert configured.sync_checkpoint_secret != ""


def test_batch_identifier_cannot_mask_changed_contents(database: Session) -> None:
    principal = _principal("alice")
    device = _register_device(database, "alice")
    batch = _batch(device.id)
    upload_batch(batch, principal, _settings(), database)

    changed_payload = batch.model_dump(mode="json")
    changed_payload["workouts"][0]["distance_meters"] = 5100
    changed_batch = IngestionBatchInput.model_validate(changed_payload)

    with pytest.raises(HTTPException) as error:
        upload_batch(changed_batch, principal, _settings(), database)
    assert error.value.status_code == 409
    assert "different contents" in error.value.detail


def test_legacy_local_poc_path_remains_available_only_in_development(database: Session) -> None:
    legacy_user_id = uuid.uuid4()
    settings = _settings()
    device = register_device(
        DeviceCreate(user_id=legacy_user_id, source="mobile", platform="android"),
        None,
        settings,
        database,
    )
    receipt = upload_batch(_batch(device.id), None, settings, database)
    assert receipt.status == "accepted"

    secure_settings = Settings(
        environment="test", auth_mode="development", allow_legacy_anonymous_dev=False
    )
    with pytest.raises(HTTPException) as error:
        get_workouts(None, None, secure_settings, database)
    assert error.value.status_code == 401


def test_goals_are_account_owned_and_progress_uses_only_workout_facts(database: Session) -> None:
    alice = _principal("alice")
    bob = _principal("bob")
    alice_device = _register_device(database, "alice")
    bob_device = _register_device(database, "bob")
    upload_batch(_batch(alice_device.id), alice, _settings(), database)
    upload_batch(_batch(bob_device.id), bob, _settings(), database)

    running_count = create_goal(
        GoalCreate.model_validate(
            {
                "kind": "workout_count",
                "title": "  Run four times  ",
                "target_value": 4,
                "target_unit": "workouts",
                "activity_type": "running",
            }
        ),
        alice,
        database,
    )
    assert running_count.title == "Run four times"
    assert running_count.status.value == "active"
    assert running_count.current_progress is not None
    assert running_count.current_progress.value == 1
    assert running_count.current_progress.unit.value == "workouts"
    assert running_count.current_progress.source == "account_workout_facts"
    assert running_count.current_progress.included_workout_count == 1

    distance = create_goal(
        GoalCreate.model_validate(
            {
                "kind": "distance",
                "title": "Move 20 km",
                "target_value": 20,
                "target_unit": "kilometers",
            }
        ),
        alice,
        database,
    )
    assert distance.current_progress is not None
    assert distance.current_progress.value == 5
    assert distance.current_progress.included_workout_count == 1

    alice_goals = get_goals(100, alice, database)
    assert {str(goal.id) for goal in alice_goals} == {str(running_count.id), str(distance.id)}
    assert get_goals(100, bob, database) == []

    with pytest.raises(HTTPException) as read_error:
        get_goal(str(running_count.id), bob, database)
    assert read_error.value.status_code == 404

    with pytest.raises(HTTPException) as update_error:
        update_goal(
            str(running_count.id),
            GoalUpdate.model_validate({"status": "paused"}),
            bob,
            database,
        )
    assert update_error.value.status_code == 404

    updated = update_goal(
        str(running_count.id),
        GoalUpdate.model_validate({"status": "paused", "target_value": 5}),
        alice,
        database,
    )
    assert updated.status.value == "paused"
    assert updated.target_value == 5
    assert updated.current_progress is not None
    assert updated.current_progress.value == 1


def test_goals_reject_incompatible_or_client_supplied_progress(database: Session) -> None:
    alice = _principal("alice")
    goal = create_goal(
        GoalCreate.model_validate(
            {
                "kind": "distance",
                "title": "Move 2 km",
                "target_value": 2,
                "target_unit": "kilometers",
            }
        ),
        alice,
        database,
    )

    with pytest.raises(ValueError):
        GoalCreate.model_validate(
            {
                "kind": "distance",
                "title": "Invalid unit",
                "target_value": 2,
                "target_unit": "workouts",
            }
        )
    with pytest.raises(ValueError):
        GoalUpdate.model_validate({})
    with pytest.raises(ValueError):
        GoalUpdate.model_validate({"target_value": None})
    with pytest.raises(ValueError):
        GoalUpdate.model_validate({"current_progress": 9000})

    with pytest.raises(HTTPException) as incompatible_patch:
        update_goal(
            str(goal.id),
            GoalUpdate.model_validate({"kind": "duration"}),
            alice,
            database,
        )
    assert incompatible_patch.value.status_code == 422


def _training_plan_payload(*, goal_id: str | None = None) -> dict:
    return {
        "title": "  Autumn 10K base  ",
        "status": "draft",
        "goal_id": goal_id,
        "start_date": "2026-10-10",
        "end_date": "2026-11-07",
    }


def _planned_session_payload(*, scheduled_at: str = "2026-10-12T06:30:00Z") -> dict:
    return {
        "scheduled_at": scheduled_at,
        "activity_type": "running",
        "target_duration_seconds": 2400,
        "effort_label": " easy ",
        "notes": "  User-authored steady run.  ",
    }


def test_training_plans_enforce_account_owned_goals_and_audit_writes(database: Session) -> None:
    alice = _principal("alice")
    bob = _principal("bob")
    alice_goal = create_goal(
        GoalCreate.model_validate(
            {
                "kind": "distance",
                "title": "Run 100 km",
                "target_value": 100,
                "target_unit": "kilometers",
            }
        ),
        alice,
        database,
    )

    plan = create_training_plan(
        TrainingPlanCreate.model_validate(_training_plan_payload(goal_id=str(alice_goal.id))),
        alice,
        database,
    )
    assert plan.title == "Autumn 10K base"
    assert str(plan.goal_id) == str(alice_goal.id)
    assert plan.status.value == "draft"
    assert plan.start_date.isoformat() == "2026-10-10"

    alice_plans = get_training_plans(100, None, alice, database)
    assert [str(item.id) for item in alice_plans] == [str(plan.id)]
    assert get_training_plans(100, None, bob, database) == []

    with pytest.raises(HTTPException) as link_error:
        create_training_plan(
            TrainingPlanCreate.model_validate(_training_plan_payload(goal_id=str(alice_goal.id))),
            bob,
            database,
        )
    assert link_error.value.status_code == 404

    bob_goal = create_goal(
        GoalCreate.model_validate(
            {
                "kind": "workout_count",
                "title": "Bob's private goal",
                "target_value": 3,
                "target_unit": "workouts",
            }
        ),
        bob,
        database,
    )
    with pytest.raises(HTTPException) as relink_error:
        update_training_plan(
            str(plan.id),
            TrainingPlanUpdate.model_validate({"goal_id": str(bob_goal.id)}),
            alice,
            database,
        )
    assert relink_error.value.status_code == 404

    with pytest.raises(HTTPException) as read_error:
        get_training_plan(str(plan.id), bob, database)
    assert read_error.value.status_code == 404
    with pytest.raises(HTTPException) as update_error:
        update_training_plan(
            str(plan.id),
            TrainingPlanUpdate.model_validate({"status": "active"}),
            bob,
            database,
        )
    assert update_error.value.status_code == 404

    updated = update_training_plan(
        str(plan.id),
        TrainingPlanUpdate.model_validate({"status": "active", "goal_id": None}),
        alice,
        database,
    )
    assert updated.status.value == "active"
    assert updated.goal_id is None

    alice_user = database.scalar(select(User).where(User.subject == alice.subject))
    assert alice_user is not None
    actions = database.scalars(
        select(AuditEvent.action)
        .where(AuditEvent.user_id == alice_user.id)
        .order_by(AuditEvent.id.asc())
    ).all()
    assert "training_plan.created" in actions
    assert "training_plan.updated" in actions


def test_planned_sessions_preserve_calendar_targets_and_account_isolation(database: Session) -> None:
    alice = _principal("alice")
    bob = _principal("bob")
    plan = create_training_plan(
        TrainingPlanCreate.model_validate(_training_plan_payload()), alice, database
    )
    first_session = create_planned_session(
        str(plan.id),
        PlannedSessionCreate.model_validate(_planned_session_payload()),
        alice,
        database,
    )
    assert first_session.effort_label == "easy"
    assert first_session.notes == "User-authored steady run."
    assert first_session.status.value == "planned"
    assert first_session.scheduled_at.isoformat() == "2026-10-12T06:30:00+00:00"

    date_filtered_sessions = get_planned_sessions(
        str(plan.id), 100, date(2026, 10, 12), date(2026, 10, 12), alice, database
    )
    assert [str(item.id) for item in date_filtered_sessions] == [str(first_session.id)]

    with pytest.raises(HTTPException) as outside_plan:
        create_planned_session(
            str(plan.id),
            PlannedSessionCreate.model_validate(
                _planned_session_payload(scheduled_at="2026-11-08T06:30:00Z")
            ),
            alice,
            database,
        )
    assert outside_plan.value.status_code == 422

    with pytest.raises(HTTPException) as foreign_read:
        get_planned_sessions(str(plan.id), 100, None, None, bob, database)
    assert foreign_read.value.status_code == 404
    with pytest.raises(HTTPException) as foreign_update:
        update_planned_session(
            str(plan.id),
            str(first_session.id),
            PlannedSessionUpdate.model_validate({"status": "completed"}),
            bob,
            database,
        )
    assert foreign_update.value.status_code == 404

    with pytest.raises(HTTPException) as no_target:
        update_planned_session(
            str(plan.id),
            str(first_session.id),
            PlannedSessionUpdate.model_validate({"target_duration_seconds": None}),
            alice,
            database,
        )
    assert no_target.value.status_code == 422

    with pytest.raises(HTTPException) as move_outside_plan:
        update_planned_session(
            str(plan.id),
            str(first_session.id),
            PlannedSessionUpdate.model_validate({"scheduled_at": "2026-11-08T06:30:00Z"}),
            alice,
            database,
        )
    assert move_outside_plan.value.status_code == 422

    completed = update_planned_session(
        str(plan.id),
        str(first_session.id),
        PlannedSessionUpdate.model_validate(
            {"status": "completed", "target_distance_meters": 5000}
        ),
        alice,
        database,
    )
    assert completed.status.value == "completed"
    assert completed.target_duration_seconds == 2400
    assert completed.target_distance_meters == 5000

    second_session = create_planned_session(
        str(plan.id),
        PlannedSessionCreate.model_validate(
            _planned_session_payload(scheduled_at="2026-10-13T06:30:00Z")
        ),
        alice,
        database,
    )
    third_session = create_planned_session(
        str(plan.id),
        PlannedSessionCreate.model_validate(
            _planned_session_payload(scheduled_at="2026-10-14T06:30:00Z")
        ),
        alice,
        database,
    )
    bounded_sessions = get_planned_sessions(str(plan.id), 2, None, None, alice, database)
    assert [str(item.id) for item in bounded_sessions] == [
        str(first_session.id),
        str(second_session.id),
    ]
    assert str(third_session.id) not in {str(item.id) for item in bounded_sessions}

    with pytest.raises(HTTPException) as shrink_error:
        update_training_plan(
            str(plan.id),
            TrainingPlanUpdate.model_validate({"end_date": "2026-10-11"}),
            alice,
            database,
        )
    assert shrink_error.value.status_code == 422

    alice_user = database.scalar(select(User).where(User.subject == alice.subject))
    assert alice_user is not None
    actions = database.scalars(
        select(AuditEvent.action)
        .where(AuditEvent.user_id == alice_user.id)
        .order_by(AuditEvent.id.asc())
    ).all()
    assert "planned_session.created" in actions
    assert "planned_session.updated" in actions


def test_training_plan_contracts_reject_invalid_windows_and_session_targets() -> None:
    normalized_session = PlannedSessionCreate.model_validate(
        {
            "scheduled_at": "2026-10-12T06:30:00+05:30",
            "activity_type": "running",
            "effort_label": "easy",
            "target_duration_seconds": 1200,
        }
    )
    assert normalized_session.scheduled_at.isoformat() == "2026-10-12T01:00:00+00:00"
    with pytest.raises(ValueError):
        TrainingPlanCreate.model_validate(
            {
                **_training_plan_payload(),
                "start_date": "2026-11-08",
                "end_date": "2026-10-10",
            }
        )
    with pytest.raises(ValueError):
        TrainingPlanCreate.model_validate(
            {
                **_training_plan_payload(),
                "end_date": "2028-01-01",
            }
        )
    with pytest.raises(ValueError):
        PlannedSessionCreate.model_validate(
            {
                "scheduled_at": "2026-10-12T06:30:00",
                "activity_type": "running",
                "effort_label": "easy",
                "target_duration_seconds": 1200,
            }
        )
    with pytest.raises(ValueError):
        PlannedSessionCreate.model_validate(
            {
                "scheduled_at": "2026-10-12T06:30:00Z",
                "activity_type": "running",
                "effort_label": "easy",
            }
        )
    with pytest.raises(ValueError):
        PlannedSessionUpdate.model_validate({})


@pytest.mark.parametrize("elapsed_seconds", ([10, 10], [10, 9]))
def test_ingestion_rejects_duplicate_or_non_increasing_sample_times_over_http(
    database: Session, post_api, elapsed_seconds: list[int]
) -> None:
    device = _register_device(database, "alice")
    payload = _batch(device.id).model_dump(mode="json")
    payload["workouts"][0]["samples"] = [
        {"elapsed_seconds": value} for value in elapsed_seconds
    ]

    response = post_api(
        "/v1/ingestion/batches", payload, token="Bearer dev:alice"
    )

    assert response.status_code == 422
    errors = response.json()["detail"]
    assert any(
        error["loc"] == ["body", "workouts", 0, "samples"]
        and "strictly increasing" in error["msg"]
        for error in errors
    )
    # Validation happens before the route can turn the duplicate sample's
    # database uniqueness error into a 409 conflict.
    assert database.scalar(select(func.count()).select_from(Workout)) == 0
    assert database.scalar(select(func.count()).select_from(IngestionBatch)) == 0


@pytest.mark.parametrize(
    "path",
    [
        (),
        ("workouts", 0),
        ("workouts", 0, "samples", 0),
    ],
)
def test_ingestion_rejects_unknown_canonical_fields_over_http(
    database: Session, post_api, path: tuple[str | int, ...]
) -> None:
    device = _register_device(database, "alice")
    payload = _batch(device.id).model_dump(mode="json")
    target = payload
    for part in path:
        target = target[part]
    target["unexpected_contract_field"] = True

    response = post_api(
        "/v1/ingestion/batches", payload, token="Bearer dev:alice"
    )

    assert response.status_code == 422
    assert any(
        error["type"] == "extra_forbidden"
        and error["loc"] == ["body", *path, "unexpected_contract_field"]
        for error in response.json()["detail"]
    )
    assert database.scalar(select(func.count()).select_from(Workout)) == 0


def test_ingestion_rejects_impossible_pause_timing_over_http(
    database: Session, post_api
) -> None:
    device = _register_device(database, "alice")
    payload = _batch(device.id).model_dump(mode="json")
    payload["workouts"][0]["moving_seconds"] = 1_700
    payload["workouts"][0]["paused_duration_seconds"] = 200

    response = post_api(
        "/v1/ingestion/batches", payload, token="Bearer dev:alice"
    )

    assert response.status_code == 422
    assert any(
        "moving_seconds plus paused_duration_seconds" in error["msg"]
        for error in response.json()["detail"]
    )
    assert database.scalar(select(func.count()).select_from(Workout)) == 0


def test_legacy_schema_upgrade_backfills_user_ownership(tmp_path) -> None:
    database_path = tmp_path / "legacy.db"
    engine = create_engine(f"sqlite:///{database_path}")
    legacy_user_id = str(uuid.uuid4())
    legacy_device_id = str(uuid.uuid4())
    legacy_workout_id = str(uuid.uuid4())

    with engine.begin() as connection:
        connection.execute(
            text(
                "CREATE TABLE devices ("
                "id VARCHAR(36) PRIMARY KEY, user_id VARCHAR(36) NOT NULL, "
                "source VARCHAR(32) NOT NULL, platform VARCHAR(32) NOT NULL, "
                "manufacturer VARCHAR(80), model VARCHAR(120), "
                "capabilities JSON NOT NULL, created_at DATETIME NOT NULL)"
            )
        )
        connection.execute(
            text(
                "INSERT INTO devices (id, user_id, source, platform, capabilities, created_at) "
                "VALUES (:id, :user_id, 'mobile', 'android', '{}', CURRENT_TIMESTAMP)"
            ),
            {"id": legacy_device_id, "user_id": legacy_user_id},
        )
        # Deliberately model a workout table from before durable sync cursor
        # ordering existed. ``Base.metadata.create_all`` does not alter an
        # existing table, so the migration below must add/backfill the column.
        connection.execute(
            text(
                "CREATE TABLE workouts ("
                "id VARCHAR(36) PRIMARY KEY, device_id VARCHAR(36) NOT NULL, "
                "source VARCHAR(32) NOT NULL, activity_type VARCHAR(32) NOT NULL, "
                "started_at DATETIME NOT NULL, ended_at DATETIME NOT NULL, "
                "duration_seconds INTEGER NOT NULL, distance_meters FLOAT, "
                "timezone VARCHAR(64) NOT NULL, raw_metadata JSON NOT NULL, "
                "created_at DATETIME NOT NULL)"
            )
        )
        connection.execute(
            text(
                "INSERT INTO workouts ("
                "id, device_id, source, activity_type, started_at, ended_at, "
                "duration_seconds, distance_meters, timezone, raw_metadata, created_at) "
                "VALUES (:id, :device_id, 'mobile', 'running', CURRENT_TIMESTAMP, "
                "CURRENT_TIMESTAMP, 60, 100, 'UTC', '{}', CURRENT_TIMESTAMP)"
            ),
            {"id": legacy_workout_id, "device_id": legacy_device_id},
        )
        # Existing installs may also have a pre-lineage sample table. Metadata
        # creation intentionally leaves it untouched, so the additive upgrade
        # below must supply its false-default boundary marker.
        connection.execute(
            text(
                "CREATE TABLE workout_samples ("
                "id INTEGER PRIMARY KEY, workout_id VARCHAR(36) NOT NULL, "
                "elapsed_seconds INTEGER NOT NULL, heart_rate_bpm INTEGER, "
                "latitude FLOAT, longitude FLOAT, accuracy_meters FLOAT)"
            )
        )
        connection.execute(
            text(
                "INSERT INTO workout_samples ("
                "id, workout_id, elapsed_seconds, heart_rate_bpm, latitude, longitude, accuracy_meters) "
                "VALUES (1, :workout_id, 5, 124, 12.9716, 77.5946, 6)"
            ),
            {"workout_id": legacy_workout_id},
        )

    Base.metadata.create_all(engine)
    # A schema created before the pull-protocol revision has no composite
    # cursor index. Remove the fresh-model index so this test proves the
    # additive migration recreates it for an existing workout table.
    with engine.begin() as connection:
        connection.execute(text("DROP INDEX IF EXISTS ix_workouts_device_created_id"))
    apply_schema_upgrades(engine)

    with Session(engine) as db:
        user = db.get(User, legacy_user_id)
        assert user is not None
        assert user.subject == f"development|{legacy_user_id}"
        # Exercise the same ORM relationship and Pydantic read projection used
        # by the API. The legacy sample must gain a false marker rather than
        # becoming a nullable value that breaks response serialization.
        migrated_workouts = get_workouts(
            None,
            _principal(legacy_user_id),
            _settings(),
            db,
        )
        assert len(migrated_workouts) == 1
        assert str(migrated_workouts[0].id) == legacy_workout_id
        assert migrated_workouts[0].moving_seconds is None
        assert migrated_workouts[0].paused_duration_seconds is None
        assert len(migrated_workouts[0].samples) == 1
        assert migrated_workouts[0].samples[0].is_gps_reacquisition is False

    column_names = {column["name"] for column in inspect(engine).get_columns("devices")}
    assert {"last_seen_at", "revoked_at"}.issubset(column_names)
    goal_column_names = {column["name"] for column in inspect(engine).get_columns("goals")}
    assert {
        "id",
        "user_id",
        "kind",
        "title",
        "target_value",
        "target_unit",
        "target_date",
        "status",
        "created_at",
        "updated_at",
    }.issubset(goal_column_names)
    training_plan_column_names = {
        column["name"] for column in inspect(engine).get_columns("training_plans")
    }
    assert {
        "id",
        "user_id",
        "goal_id",
        "title",
        "status",
        "start_date",
        "end_date",
        "created_at",
        "updated_at",
    }.issubset(training_plan_column_names)
    planned_session_column_names = {
        column["name"] for column in inspect(engine).get_columns("planned_sessions")
    }
    assert {
        "id",
        "plan_id",
        "scheduled_at",
        "activity_type",
        "target_duration_seconds",
        "target_distance_meters",
        "effort_label",
        "notes",
        "status",
        "created_at",
        "updated_at",
    }.issubset(planned_session_column_names)
    with engine.connect() as connection:
        revisions = connection.execute(text("SELECT revision FROM schema_revisions")).scalars().all()
    assert AUTH_ISOLATION_REVISION in revisions
    assert GOALS_FOUNDATION_REVISION in revisions
    assert TRAINING_PLANNING_FOUNDATION_REVISION in revisions
    assert WORKOUT_SYNC_PULL_REVISION in revisions
    assert WORKOUT_SYNC_SEQUENCE_REVISION in revisions
    assert WORKOUT_SYNC_FIDELITY_REVISION in revisions
    workout_indexes = {index["name"] for index in inspect(engine).get_indexes("workouts")}
    assert "ix_workouts_device_created_id" in workout_indexes
    assert "ix_workouts_device_sync_sequence" in workout_indexes
    workout_column_names = {column["name"] for column in inspect(engine).get_columns("workouts")}
    assert "sync_sequence" in workout_column_names
    assert {"moving_seconds", "paused_duration_seconds"}.issubset(workout_column_names)
    sample_column_names = {column["name"] for column in inspect(engine).get_columns("workout_samples")}
    assert "is_gps_reacquisition" in sample_column_names
    with engine.connect() as connection:
        sync_sequence = connection.execute(
            text("SELECT sync_sequence FROM workouts")
        ).scalar_one()
        gps_reacquisition_marker = connection.execute(
            text("SELECT is_gps_reacquisition FROM workout_samples WHERE id = 1")
        ).scalar_one()
        next_sequence = connection.execute(
            text(
                "SELECT next_workout_sequence FROM workout_sync_states "
                "WHERE user_id = :user_id"
            ),
            {"user_id": legacy_user_id},
        ).scalar_one()
    assert sync_sequence == 1
    assert gps_reacquisition_marker == 0
    assert next_sequence == 2
    engine.dispose()
