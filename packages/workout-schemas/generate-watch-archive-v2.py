"""Regenerate the v2 schema from the immutable v1 sensor/session contract."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MAX_SAFE = 9_007_199_254_740_991

def obj(properties):
    return {"type": "object", "additionalProperties": False, "required": list(properties), "properties": properties}

def number(integer=False, maximum=MAX_SAFE, minimum=0):
    return {"type": "integer" if integer else "number", "minimum": minimum, "maximum": maximum}

def nullable(schema):
    return {"anyOf": [{"type": "null"}, schema]}

def array(items, maximum, minimum=0):
    return {"type": "array", "items": items, "minItems": minimum, "maxItems": maximum}

stage = obj({
    "label": {"type": "string", "minLength": 1, "maxLength": 64},
    "durationMillis": nullable(number(True, 21_600_000, 1_000)),
    "distanceMeters": nullable(number(False, 100_000, 1)),
})
stage["oneOf"] = [
    {"properties": {"durationMillis": {"type": "integer"}, "distanceMeters": {"type": "null"}}},
    {"properties": {"durationMillis": {"type": "null"}, "distanceMeters": {"type": "number"}}},
]
plan = obj({
    "revisionId": {"type": "string", "minLength": 1, "maxLength": 100},
    "activity": {"enum": ["running", "walking", "cycling"]},
    "stages": array(stage, 128, 1),
})
lap = obj({
    "number": number(True, 1000, 1), "source": {"enum": ["manual", "auto_distance"]},
    "activeMillis": number(True), "distanceMeters": nullable(number()),
    "endActiveMillis": number(True), "endDistanceMeters": nullable(number()),
})
event = obj({
    "stageIndex": number(True, 127), "reason": {"enum": ["target", "manual_skip"]},
    "activeMillis": number(True), "distanceMeters": nullable(number()),
})
execution = obj({
    "version": {"const": 1}, "state": {"enum": ["ended", "checkpoint"]},
    "activeMillis": number(True), "distanceMeters": nullable(number()),
    "stageIndex": number(True, 128), "autoLapDistanceMeters": nullable(number(False, 100_000, 1)),
    "plan": nullable(plan), "laps": array(lap, 1000), "events": array(event, 128),
})
schema = json.loads((ROOT / "watch-archive-v1.schema.json").read_text())
schema["$id"] = "https://neuron.example/schemas/watch-archive-v2.json"
schema["title"] = "Neuron Watch Archive v2"
schema["$comment"] = (
    "v1 sensor/session constraints remain. Semantic validators also enforce UTF-8 <=16 MiB, total samples <=100000, "
    "stream/sample identity, matching plan activity, <=24h timed targets, stage/event order/count, lap duration deltas, "
    "and execution/lap/event active times bounded by the saved session. Wall-clock changes remain intact. "
    "Execution may be a last durable checkpoint, not a complete final record. Routes, pause/availability ledger and quality are not invented."
)
schema["required"].append("execution")
schema["properties"]["version"] = {"const": 2}
schema["properties"]["execution"] = nullable(execution)
(ROOT / "watch-archive-v2.schema.json").write_text(json.dumps(schema, indent=2) + "\n")
