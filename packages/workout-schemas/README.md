# Canonical workout schemas

`workout.schema.json` is the transport-neutral contract used by mobile, Wear OS, Zepp OS, and provider imports. Clients generate a stable `workout_id` when recording starts and never replace it during a retry.

Backend validation is currently implemented in `backend/app/schemas/contracts.py`. The published schema is structurally regression-checked against that Pydantic ingestion model in `backend/tests/test_workout_schema_contract.py`; relational timing and sample-order rules remain enforced by the API validator and are documented in the schema comment.

Before independent native/provider producers rely on this contract, publish it as a versioned package and generate Kotlin, TypeScript, and Python representations from the same source.

## Watch archives v1 and v2

`watch-archive-v1.schema.json` is a separate, explicit file interchange for ended
watch sessions and their recorded sensor streams. It does not change the
existing API workout contract. The shared fixture is
`fixtures/watch-archive-v1-valid.json`; phone contract tests consume this file.

The Kotlin `WatchArchiveCodec` now writes `watch-archive-v2.schema.json` by
default. Version 2 adds a nullable execution checkpoint: the immutable plan
revision and time/distance targets, observed stage events, manual/automatic
laps and the selected auto-lap distance. An ended sensor session can still have
an incomplete execution checkpoint after an interruption; the archive and UI
label this explicitly. It never invents a completed stage or exact distance
crossing time. The shared `fixtures/watch-archive-v2-valid.json` is consumed by
both Kotlin Android and TypeScript contract tests. The v1 schema and canonical
property order remain unchanged so existing local imports retain their identity.

The phone's `parseWatchArchive` accepts both versions and validates them before
any database transaction. In addition to the structural
schema, semantic validation enforces a 16 MiB UTF-8 file limit, 100,000 total
samples, unique metric streams, and strictly increasing provider timestamps
inside each stream. Oversize exports/imports fail rather than silently trimming
samples. Wall-clock timestamps may move backwards during a clock adjustment.

Every stream carries an explicit unit. Unknown cumulative values remain null.
Sample quality is `unclassified`: the current watch sample store does not retain
individual accuracy flags. Neither version contains a GPS route, availability
events, or pause intervals. Version 1 also lacks the execution extension. These
archives cannot
support time-in-zone, time-weighted summaries or coverage claims. It is a first
data-ownership increment, not the complete advanced activity/sensor model.

Source IDs are file claims, not an authenticated device connection. Exported
JSON is plaintext private sensor data, shared only through an explicit owner
action. An installation-scoped random device ID avoids hardware identifiers.
Phone imports are stored separately from GPS workouts and are excluded from
phone goals, gear mileage and analytics; identical source/app/session payloads
are idempotent. A matching v1 import, or v2 with null execution, can gain a v2
execution checkpoint only when every base session and sensor value is identical.
This preserves the original import time and creates no second activity. A later
v1 import never removes existing execution data. Different base payloads or
changed non-null execution are rejected: an imported incomplete checkpoint
cannot currently be upgraded to a final checkpoint. ID-only deletion
markers prevent an old file from resurrecting a removed imported record.

The phone uses Android's [document picker](https://developer.android.com/training/data-storage/shared/documents-files)
for a one-time read of the selected file without broad storage permissions.
Providers chosen by the owner can have their own network behavior. This path
adds no automatic synchronization or network permission to Neuron.

Execution validation additionally checks at most 128 stages and 1,000 laps,
ordered observations within the checkpoint's active time, sequential stage/lap
indices, and bounded finite targets. Duration/distance relations are enforced
by the two codecs, beyond JSON Schema's structural rules. Fractional metres and
milliseconds remain in the archive; the display rounds these for readability.
`generate-watch-archive-v2.py` regenerates v2's structural extension from the
unchanged v1 schema.
