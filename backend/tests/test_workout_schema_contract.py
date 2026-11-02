"""Regression checks for the published canonical workout JSON Schema.

``WorkoutInput`` remains the authoritative ingestion boundary until the shared
schema is generated from it.  These checks make an accidental hand-edited
drift visible in CI without requiring an additional JSON Schema runtime
dependency in the API package.
"""

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest

from app.schemas.contracts import WorkoutInput


_REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
_SHARED_SCHEMA_PATH = _REPOSITORY_ROOT / "packages" / "workout-schemas" / "workout.schema.json"

# These annotate a schema for people/tools but do not change which JSON
# instances it accepts.  The package owns its identifier and human-facing
# title, while Pydantic owns the structural ingestion contract.
_NON_STRUCTURAL_SCHEMA_KEYS = frozenset(
    {"$schema", "$id", "$comment", "title", "description", "examples"}
)
_COORDINATE_PAIR_CONSTRAINTS = [
    {
        "if": {
            "properties": {"latitude": {"type": "number"}},
            "required": ["latitude"],
        },
        "then": {
            "properties": {"longitude": {"type": "number"}},
            "required": ["longitude"],
        },
    },
    {
        "if": {
            "properties": {"longitude": {"type": "number"}},
            "required": ["longitude"],
        },
        "then": {
            "properties": {"latitude": {"type": "number"}},
            "required": ["latitude"],
        },
    },
]


def _structural_schema(value: Any) -> Any:
    """Drop documentation/package identity before comparing schema behavior."""

    if isinstance(value, Mapping):
        return {
            key: _structural_schema(child)
            for key, child in value.items()
            if key not in _NON_STRUCTURAL_SCHEMA_KEYS
        }
    if isinstance(value, list):
        return [_structural_schema(child) for child in value]
    return value


def _published_ingestion_structure(schema: Mapping[str, Any]) -> dict[str, Any]:
    """Return the generated portion of the published schema.

    The coordinate-pair ``allOf`` rule is intentionally shared-schema-only:
    Pydantic enforces the equivalent model validator at runtime but does not
    emit it from ``model_json_schema``.
    """

    normalized = _structural_schema(schema)
    normalized["$defs"]["WorkoutSampleInput"].pop("allOf", None)
    return normalized


@pytest.fixture()
def shared_workout_schema() -> dict[str, Any]:
    return json.loads(_SHARED_SCHEMA_PATH.read_text(encoding="utf-8"))


@pytest.fixture()
def legacy_workout_payload() -> dict[str, Any]:
    """An old client payload that relies on the ingestion defaults.

    Omission of ``schema_version`` is deliberately supported by the API, and
    the nullable timing facts remain explicit ``null`` rather than invented
    values.  It provides a compact executable example of the compatibility
    policy represented by the published contract.
    """

    return {
        "workout_id": "00000000-0000-4000-8000-000000000001",
        "device_id": "00000000-0000-4000-8000-000000000002",
        "source": "mobile",
        "activity_type": "running",
        "started_at": "2026-10-13T06:30:00Z",
        "duration_seconds": 1800,
        "moving_seconds": None,
        "paused_duration_seconds": None,
        "distance_meters": None,
        "metadata": {
            "client_build": "1.0.0",
            "retry_count": 0,
            "battery_saver": False,
            "optional_label": None,
        },
        "samples": [],
    }


def test_published_workout_schema_matches_authoritative_ingestion_structure(
    shared_workout_schema: dict[str, Any],
) -> None:
    """Keep fields, defaults, nullable values, bounds, and item limits aligned.

    The generated Pydantic schema covers the primitive metadata value union,
    sample/item constraints, and all field-level numeric limits.  Runtime-only
    cross-field validators remain covered by ingestion tests.
    """

    assert _published_ingestion_structure(shared_workout_schema) == _structural_schema(
        WorkoutInput.model_json_schema()
    )

    # Pydantic does not emit this model validator in ``model_json_schema``.
    # It is nevertheless expressible in JSON Schema and must stay alongside
    # the generated field structure, so standalone producers cannot submit a
    # one-sided coordinate pair that the API rejects.
    assert shared_workout_schema["$defs"]["WorkoutSampleInput"]["allOf"] == (
        _COORDINATE_PAIR_CONSTRAINTS
    )


def test_legacy_workout_defaults_are_represented_by_the_published_contract(
    shared_workout_schema: dict[str, Any],
    legacy_workout_payload: dict[str, Any],
) -> None:
    """Document the compatibility behavior that clients can safely depend on."""

    workout = WorkoutInput.model_validate(legacy_workout_payload)

    assert workout.schema_version == 1
    assert workout.timezone == "UTC"
    assert workout.moving_seconds is None
    assert workout.paused_duration_seconds is None
    assert workout.distance_meters is None

    # A JSON Schema ``default`` is documentation only; making the field
    # optional is what lets the same legacy payload validate remotely.
    assert "schema_version" not in shared_workout_schema["required"]
    assert shared_workout_schema["properties"]["schema_version"]["default"] == 1

    for timing_field in ("moving_seconds", "paused_duration_seconds", "distance_meters"):
        assert {"type": "null"} in shared_workout_schema["properties"][timing_field]["anyOf"]
