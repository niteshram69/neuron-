"""Bounded, account-scoped pull synchronization for canonical workouts.

The existing workout list remains a simple workspace read.  This module is a
separate protocol for a future opt-in companion: it uses a stable server-side
snapshot and a resumable checkpoint so a temporary network failure does not
force a client to guess where to resume.  Checkpoints are not credentials;
every database query is still scoped to the authenticated account.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
from dataclasses import dataclass

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.db.models import Device, Workout


_CHECKPOINT_VERSION = 2
_CHECKPOINT_KEYS = {
    "version",
    "account_fingerprint",
    "after_sync_sequence",
    "snapshot_sync_sequence",
}
_BASE64URL = re.compile(r"[A-Za-z0-9_-]+")
_MAX_CHECKPOINT_LENGTH = 512
_MAX_SYNC_SEQUENCE = 2**63 - 1
_ACCOUNT_FINGERPRINT_CONTEXT = b"neuron-workout-sync-account-v1\0"
_CHECKPOINT_SIGNATURE_CONTEXT = b"neuron-workout-sync-checkpoint-v1\0"


@dataclass(frozen=True)
class WorkoutSyncCheckpoint:
    """A position in one account's commit-serialized workout ordering."""

    after_sync_sequence: int
    snapshot_sync_sequence: int


@dataclass(frozen=True)
class WorkoutSyncPage:
    workouts: list[Workout]
    checkpoint: str
    has_more: bool


def _account_fingerprint(user_id: str, checkpoint_secret: str) -> str:
    """Bind a checkpoint without putting the durable account ID in its payload."""

    return hmac.new(
        checkpoint_secret.encode("utf-8"),
        _ACCOUNT_FINGERPRINT_CONTEXT + user_id.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def _invalid_checkpoint() -> HTTPException:
    # Deliberately use the same response for malformed and foreign-account
    # values: a checkpoint must not become an account-enumeration oracle.
    return HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Invalid workout sync checkpoint.",
    )


def _parse_sync_sequence(value: object) -> int:
    if (
        not isinstance(value, int)
        or isinstance(value, bool)
        or value < 0
        or value > _MAX_SYNC_SEQUENCE
    ):
        raise ValueError("sync sequence is invalid")
    return value


def _encode_base64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _decode_base64url(value: str) -> bytes:
    if not value or _BASE64URL.fullmatch(value) is None:
        raise ValueError("not a base64url segment")
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _encode_checkpoint(
    user_id: str,
    checkpoint: WorkoutSyncCheckpoint,
    checkpoint_secret: str,
) -> str:
    payload = {
        "version": _CHECKPOINT_VERSION,
        "account_fingerprint": _account_fingerprint(user_id, checkpoint_secret),
        "after_sync_sequence": checkpoint.after_sync_sequence,
        "snapshot_sync_sequence": checkpoint.snapshot_sync_sequence,
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    signature = hmac.new(
        checkpoint_secret.encode("utf-8"),
        _CHECKPOINT_SIGNATURE_CONTEXT + raw,
        hashlib.sha256,
    ).digest()
    return f"{_encode_base64url(raw)}.{_encode_base64url(signature)}"


def _decode_checkpoint(
    value: str,
    user_id: str,
    checkpoint_secret: str,
) -> WorkoutSyncCheckpoint:
    if not value or len(value) > _MAX_CHECKPOINT_LENGTH:
        raise _invalid_checkpoint()

    try:
        payload_segment, signature_segment = value.split(".")
        raw = _decode_base64url(payload_segment)
        supplied_signature = _decode_base64url(signature_segment)
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as error:
        raise _invalid_checkpoint() from error

    expected_signature = hmac.new(
        checkpoint_secret.encode("utf-8"),
        _CHECKPOINT_SIGNATURE_CONTEXT + raw,
        hashlib.sha256,
    ).digest()
    if not hmac.compare_digest(supplied_signature, expected_signature):
        raise _invalid_checkpoint()

    try:
        payload = json.loads(raw)
    except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as error:
        raise _invalid_checkpoint() from error

    if not isinstance(payload, dict) or set(payload) != _CHECKPOINT_KEYS:
        raise _invalid_checkpoint()
    if payload.get("version") != _CHECKPOINT_VERSION:
        raise _invalid_checkpoint()
    account_fingerprint = payload.get("account_fingerprint")
    if not isinstance(account_fingerprint, str) or not hmac.compare_digest(
        account_fingerprint, _account_fingerprint(user_id, checkpoint_secret)
    ):
        raise _invalid_checkpoint()

    try:
        after_sync_sequence = _parse_sync_sequence(payload.get("after_sync_sequence"))
        snapshot_sync_sequence = _parse_sync_sequence(payload.get("snapshot_sync_sequence"))
    except (TypeError, ValueError) as error:
        raise _invalid_checkpoint() from error

    if after_sync_sequence > snapshot_sync_sequence:
        raise _invalid_checkpoint()

    return WorkoutSyncCheckpoint(
        after_sync_sequence=after_sync_sequence,
        snapshot_sync_sequence=snapshot_sync_sequence,
    )


def _current_snapshot_sync_sequence(db: Session, *, user_id: str) -> int:
    """Return the highest committed sequence visible for one account."""

    highest = db.scalar(
        select(func.max(Workout.sync_sequence))
        .join(Device, Workout.device_id == Device.id)
        .where(Device.user_id == user_id)
    )
    return 0 if highest is None else int(highest)


def pull_workout_sync_page(
    db: Session,
    *,
    user_id: str,
    checkpoint: str | None,
    checkpoint_secret: str,
    limit: int,
) -> WorkoutSyncPage:
    """Return one account-owned page ordered by server-assigned sequence.

    The sequence is reserved by the ingestion transaction, rather than derived
    from an activity timestamp or random client UUID. It is therefore safe to
    seek across timestamp ties and database precision differences. The stable
    snapshot prevents a page sequence from shifting while another device
    uploads new workouts.
    """

    position = (
        _decode_checkpoint(checkpoint, user_id, checkpoint_secret)
        if checkpoint is not None
        else WorkoutSyncCheckpoint(
            after_sync_sequence=0,
            snapshot_sync_sequence=_current_snapshot_sync_sequence(db, user_id=user_id),
        )
    )

    statement = (
        select(Workout)
        .join(Device, Workout.device_id == Device.id)
        .where(Device.user_id == user_id)
        .where(Workout.sync_sequence <= position.snapshot_sync_sequence)
        .where(Workout.sync_sequence > position.after_sync_sequence)
        .options(selectinload(Workout.samples))
        .order_by(Workout.sync_sequence.asc())
        .limit(limit + 1)
    )

    fetched = list(db.scalars(statement))
    has_more = len(fetched) > limit
    workouts = fetched[:limit]

    if workouts:
        last = workouts[-1]
        next_after_sync_sequence = last.sync_sequence
    else:
        next_after_sync_sequence = position.after_sync_sequence

    # Once a snapshot has been drained, advance only its upper bound. The
    # durable position stays at the last returned workout, so a future call
    # picks up only rows committed after that position.
    next_snapshot_sync_sequence = position.snapshot_sync_sequence
    if not has_more:
        next_snapshot_sync_sequence = max(
            position.snapshot_sync_sequence,
            next_after_sync_sequence,
            _current_snapshot_sync_sequence(db, user_id=user_id),
        )

    next_checkpoint = WorkoutSyncCheckpoint(
        after_sync_sequence=next_after_sync_sequence,
        snapshot_sync_sequence=next_snapshot_sync_sequence,
    )
    return WorkoutSyncPage(
        workouts=workouts,
        checkpoint=_encode_checkpoint(user_id, next_checkpoint, checkpoint_secret),
        has_more=has_more,
    )
