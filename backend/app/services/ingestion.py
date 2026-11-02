"""Idempotent, ownership-safe workout ingestion."""

from __future__ import annotations

import hashlib
import json

from fastapi import HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.db.models import (
    Device,
    IngestionBatch,
    Workout,
    WorkoutSample,
    WorkoutSyncState,
    utc_now,
)
from app.schemas.contracts import IngestionBatchInput, IngestionBatchReceipt, WorkoutReceipt
from app.services.accounts import add_audit_event


def _request_fingerprint(payload: IngestionBatchInput) -> str:
    """Hash canonical JSON so a reused batch ID cannot hide a changed request."""

    canonical_payload = json.dumps(
        payload.model_dump(mode="json"),
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical_payload.encode("utf-8")).hexdigest()


def _conflict(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)


def _reserve_workout_sync_sequences(
    db: Session,
    *,
    user_id: str,
    workout_count: int,
) -> list[int]:
    """Reserve a commit-serialized, account-local sequence range.

    The arithmetic update is deliberately issued before the workout inserts
    and remains in the same transaction as those inserts. Relational database
    write locks hold the account's state row until commit, so a later writer
    cannot commit a lower sequence after a pull has observed a higher one.
    A failed batch rolls the reservation back with the rest of the batch.
    """

    if workout_count == 0:
        return []

    update_result = db.execute(
        update(WorkoutSyncState)
        .where(WorkoutSyncState.user_id == user_id)
        .values(
            next_workout_sequence=(
                WorkoutSyncState.next_workout_sequence + workout_count
            )
        )
    )
    if update_result.rowcount != 1:
        raise RuntimeError("Workout sync state is missing for an account.")

    next_sequence = db.scalar(
        select(WorkoutSyncState.next_workout_sequence).where(
            WorkoutSyncState.user_id == user_id
        )
    )
    if next_sequence is None:
        raise RuntimeError("Workout sync state disappeared during reservation.")
    return list(range(next_sequence - workout_count, next_sequence))


def ingest_batch(
    db: Session,
    payload: IngestionBatchInput,
    *,
    device: Device,
) -> IngestionBatchReceipt:
    """Store a batch once, preserving its receipt for exact retries.

    The caller must already have proven access to ``device``. This function
    still verifies device/source and batch invariants because it is the final
    boundary before health and location data reach persistence.
    """

    if device.revoked_at is not None:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="Device has been revoked.")

    fingerprint = _request_fingerprint(payload)
    recorded_batch = db.get(IngestionBatch, str(payload.batch_id))
    if recorded_batch is not None:
        if recorded_batch.device_id != device.id:
            raise _conflict("Batch ID conflicts with an existing upload.")
        if (
            recorded_batch.request_fingerprint is not None
            and recorded_batch.request_fingerprint != fingerprint
        ):
            raise _conflict("A batch ID cannot be reused with different contents.")
        return IngestionBatchReceipt.model_validate_json(recorded_batch.outcome)

    existing_sequence = db.scalar(
        select(IngestionBatch).where(
            IngestionBatch.device_id == device.id,
            IngestionBatch.sequence_number == payload.sequence_number,
        )
    )
    if existing_sequence is not None:
        raise _conflict("The batch sequence number has already been used for this device.")

    existing_workouts: dict[str, Workout | None] = {}
    for incoming in payload.workouts:
        if incoming.source.value != device.source:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Workout source must match the registered device source.",
            )
        existing_workout = db.get(Workout, str(incoming.workout_id))
        if existing_workout is not None and existing_workout.device_id != device.id:
            raise _conflict("Workout ID conflicts with an existing workout.")
        existing_workouts[str(incoming.workout_id)] = existing_workout

    new_workouts = [
        incoming
        for incoming in payload.workouts
        if existing_workouts[str(incoming.workout_id)] is None
    ]
    sync_sequences = iter(
        _reserve_workout_sync_sequences(
            db,
            user_id=device.user_id,
            workout_count=len(new_workouts),
        )
    )

    receipts: list[WorkoutReceipt] = []
    for incoming in payload.workouts:
        workout = existing_workouts[str(incoming.workout_id)]
        if workout is not None:
            receipts.append(WorkoutReceipt(workout_id=incoming.workout_id, status="duplicate"))
            continue

        workout = Workout(
            id=str(incoming.workout_id),
            device_id=device.id,
            source=incoming.source.value,
            activity_type=incoming.activity_type.value,
            started_at=incoming.started_at,
            ended_at=incoming.ended_at,
            duration_seconds=incoming.duration_seconds,
            moving_seconds=incoming.moving_seconds,
            paused_duration_seconds=incoming.paused_duration_seconds,
            distance_meters=incoming.distance_meters,
            timezone=incoming.timezone,
            raw_metadata=incoming.metadata,
            sync_sequence=next(sync_sequences),
        )
        workout.samples = [
            WorkoutSample(
                elapsed_seconds=sample.elapsed_seconds,
                heart_rate_bpm=sample.heart_rate_bpm,
                latitude=sample.latitude,
                longitude=sample.longitude,
                accuracy_meters=sample.accuracy_meters,
                is_gps_reacquisition=sample.is_gps_reacquisition,
            )
            for sample in incoming.samples
        ]
        db.add(workout)
        receipts.append(WorkoutReceipt(workout_id=incoming.workout_id, status="accepted"))

    result = IngestionBatchReceipt(
        batch_id=payload.batch_id,
        status="accepted",
        workouts=receipts,
    )
    db.add(
        IngestionBatch(
            id=str(payload.batch_id),
            device_id=device.id,
            sequence_number=payload.sequence_number,
            request_fingerprint=fingerprint,
            outcome=result.model_dump_json(),
        )
    )
    device.last_seen_at = utc_now()
    add_audit_event(
        db,
        user_id=device.user_id,
        action="workout_batch.ingested",
        resource_type="ingestion_batch",
        resource_id=str(payload.batch_id),
        event_metadata={
            "sequence_number": payload.sequence_number,
            "workout_count": len(payload.workouts),
        },
    )

    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise _conflict("The batch conflicts with a concurrent upload.") from error
    return result


def list_workouts(
    db: Session,
    *,
    user_id: str | None,
    device_id: str | None = None,
) -> list[Workout]:
    statement = (
        select(Workout)
        .join(Device, Workout.device_id == Device.id)
        .options(selectinload(Workout.samples))
        .order_by(Workout.started_at.desc())
    )
    if user_id is not None:
        statement = statement.where(Device.user_id == user_id)
    if device_id:
        statement = statement.where(Workout.device_id == device_id)
    return list(db.scalars(statement))


def get_workout_for_user(
    db: Session,
    *,
    workout_id: str,
    user_id: str | None,
) -> Workout | None:
    statement = (
        select(Workout)
        .where(Workout.id == workout_id)
        .options(selectinload(Workout.samples))
    )
    if user_id is not None:
        statement = statement.join(Device, Workout.device_id == Device.id).where(
            Device.user_id == user_id
        )
    return db.scalar(statement)
