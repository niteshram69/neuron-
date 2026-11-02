"""Account and ownership helpers shared by API routes and ingestion."""

from __future__ import annotations

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import Principal
from app.db.models import AuditEvent, Device, User, WorkoutSyncState


def find_user_for_principal(db: Session, principal: Principal) -> User | None:
    return db.scalar(select(User).where(User.subject == principal.subject))


def get_or_create_user_for_principal(db: Session, principal: Principal) -> User:
    user = find_user_for_principal(db, principal)
    if user is not None:
        return user

    user = User(subject=principal.subject, auth_provider=principal.provider)
    db.add(user)
    db.flush()
    # Every newly provisioned account receives its own cursor-order state
    # before it can register a device or upload a workout. Existing accounts
    # are populated by the additive schema upgrade.
    db.add(WorkoutSyncState(user_id=user.id))
    return user


def get_owned_device_or_404(db: Session, device_id: str, user: User) -> Device:
    """Return a non-revoked device only when it belongs to this account.

    Ownership failures intentionally use 404.  This prevents an authenticated
    caller from using this endpoint to learn whether another user's identifier
    exists.
    """

    device = db.get(Device, device_id)
    if device is None or device.user_id != user.id or device.revoked_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Device not found.")
    return device


def add_audit_event(
    db: Session,
    *,
    user_id: str,
    action: str,
    resource_type: str,
    resource_id: str,
    event_metadata: dict | None = None,
) -> None:
    """Record operationally useful events without copying health/location data."""

    db.add(
        AuditEvent(
            user_id=user_id,
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            event_metadata=event_metadata or {},
        )
    )
