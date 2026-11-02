# Workout ingestion API

Neuron accepts offline-recorded workouts in compact batches. Clients retain
their local SQLite data until the API has persisted a `202 Accepted` receipt.

## Authentication and ownership

All real deployments require `Authorization: Bearer <OIDC access token>`. The
API validates the token and resolves its issuer-qualified subject to a Neuron
user. It derives device ownership from that user; a request body can never
select another account.

For development, use `Authorization: Bearer dev:<local-subject>`. The original
anonymous POC remains available only while both development authentication and
`NEURON_ALLOW_LEGACY_ANONYMOUS_DEV=true` are enabled. That compatibility switch
is unsafe for shared, staging, or production environments.

## Required authenticated flow

1. Call `GET /v1/me` after obtaining a token to provision/read the caller's
   Neuron account.
2. Call `POST /v1/devices` to register the recording device. Do not send a
   production `user_id`; the API assigns the owner from the token.
3. Call `POST /v1/ingestion/batches` with a client-generated `batch_id`, a
   per-device `sequence_number`, and one or more canonical workouts.
4. Retain local data until the client receives and persists `202 Accepted`.
5. Use `GET /v1/workouts` or `GET /v1/workouts/{workout_id}` with the same
   authenticated account to read the resulting data.

For an opt-in companion that needs resumable pull synchronization, use
`GET /v1/sync/workouts`. This endpoint always requires a bearer token—even in
local development compatibility mode—and returns an account-scoped page of at
most 25 workouts, an opaque `checkpoint`, and `has_more`. Commit each page to
the companion's local store before persisting the returned checkpoint. The
server uses an account-local, commit-serialized persistence sequence (rather
than timestamps or client UUIDs) and holds a stable snapshot while `has_more`
is true, so a late upload is fetched on the next pull rather than changing an
in-progress page or disappearing on a timestamp tie. A checkpoint is
server-HMAC-signed, account-bound resume state, not an
authorization token.

## Idempotence and validation rules

- Retrying the exact same `batch_id` and payload returns the original receipt;
  no second workout is created.
- Reusing a `batch_id` with changed contents returns `409 Conflict`.
- A `(device_id, sequence_number)` can be used once. Use a new sequence number
  for a new batch, including a batch that only contains previously known
  workout UUIDs. Reserve and persist the sequence with the local pending batch
  before making a network request; a retry must reuse that same sequence and
  batch ID, while a crash may safely leave a gap.
- Every embedded workout must name the batch device and match that registered
  device's source.
- A workout UUID already owned by another device is rejected rather than
  treated as a duplicate.
- GPS coordinates must arrive as a latitude/longitude pair, sample
  `elapsed_seconds` values must be strictly increasing (duplicates are
  invalid), and timestamps must be timezone-aware.
- `duration_seconds` is wall-clock session time. New recorders should send
  `moving_seconds` (pause-excluded active time) and
  `paused_duration_seconds` separately; both remain optional for legacy
  uploads, and their combined value cannot exceed wall duration.
- A sample with `is_gps_reacquisition=true` begins a new trusted route
  component after the recorder rejected or recovered from a GPS jump. Route
  renderers and distance/split calculations must not connect it to the prior
  sample.

The interactive development contract at `/docs` is generated directly from the
Pydantic models and is authoritative for field details. Deployment configuration
and OIDC requirements are documented in [the backend README](../../backend/README.md).
