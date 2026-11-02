# Neuron API

The FastAPI service owns account isolation for Neuron. Android and web clients
may display a device or workout only after the API has resolved the caller's
bearer identity to a Neuron user. A request never chooses an account by
submitting a production `user_id`.

## Local development

```bash
python3 -m venv .venv
. .venv/bin/activate
pip install -e '.[dev]'
uvicorn app.main:app --reload
```

The default SQLite database is `backend/neuron.db`. The API automatically
creates a new schema or performs the current non-destructive local schema
upgrade at startup.

Use a development bearer token for normal local work:

```text
Authorization: Bearer dev:alice
```

`alice` is only a local identity label; it is stored as a provider-qualified
development subject and mapped to an internal Neuron user ID. Use a different
label to model a different account.

### Temporary POC compatibility

The existing recorder POC can run unchanged in the default development setup.
When both of these conditions hold, requests without a bearer token are
accepted only for local compatibility:

```text
NEURON_AUTH_MODE=development
NEURON_ALLOW_LEGACY_ANONYMOUS_DEV=true
```

In that mode `POST /v1/devices` can use its deprecated `user_id` body field and
the old unauthenticated upload/list flow remains available. This is not user
isolation and must never be exposed outside a developer machine. Set
`NEURON_ALLOW_LEGACY_ANONYMOUS_DEV=false` as soon as Android and web send
bearer tokens.

## OIDC deployment configuration

Production and staging refuse to start with development authentication. Supply
all of the following through deployment secrets/configuration:

```text
NEURON_ENVIRONMENT=production
NEURON_AUTH_MODE=oidc
NEURON_ALLOW_LEGACY_ANONYMOUS_DEV=false
NEURON_OIDC_ISSUER=https://issuer.example.com/
NEURON_OIDC_AUDIENCE=neuron-api
NEURON_OIDC_JWKS_URL=https://issuer.example.com/.well-known/jwks.json
NEURON_OIDC_ALGORITHMS=RS256
NEURON_SYNC_CHECKPOINT_SECRET=<at-least-32-random-characters>
NEURON_DATABASE_URL=postgresql+psycopg://...
```

OIDC mode verifies issuer, audience, expiry, issue time, signature algorithm,
and signing key from the configured JWKS. `PyJWT[crypto]` is a runtime
dependency for this path. Provisioning an OIDC tenant, client applications,
redirect URLs, and secure Android/web token acquisition remains an external
deployment task; no provider credentials are stored in this repository.

## API shape

All endpoints below use `Authorization: Bearer <token>` outside the temporary
development compatibility mode.

| Endpoint | Purpose |
| --- | --- |
| `GET /v1/me` | Creates/returns the authenticated caller's local Neuron account. |
| `POST /v1/devices` | Registers a device owned by the caller. The server derives ownership. |
| `GET /v1/devices` | Lists only the caller's active devices. |
| `GET /v1/goals` | Lists a bounded page of the caller's goals with deterministic workout-fact progress. |
| `POST /v1/goals` | Creates an account-owned goal. |
| `GET /v1/goals/{goal_id}` | Reads one caller-owned goal. |
| `PATCH /v1/goals/{goal_id}` | Updates a caller-owned goal; ownership and progress are not writable. |
| `GET /v1/training-plans` | Lists a bounded page of caller-owned training plans. |
| `POST /v1/training-plans` | Creates a bounded, explicit caller-owned training plan. |
| `GET /v1/training-plans/{plan_id}` | Reads one caller-owned training plan. |
| `PATCH /v1/training-plans/{plan_id}` | Updates a caller-owned plan without changing ownership. |
| `GET /v1/training-plans/{plan_id}/sessions` | Lists a bounded, chronological slice of its planned sessions. |
| `POST /v1/training-plans/{plan_id}/sessions` | Adds one explicit session to the caller-owned plan. |
| `PATCH /v1/training-plans/{plan_id}/sessions/{session_id}` | Updates one explicit nested session. |
| `POST /v1/ingestion/batches` | Uploads workouts for one caller-owned device. |
| `GET /v1/workouts` | Lists only the caller's workouts; optional `device_id` must also be owned. |
| `GET /v1/workouts/{workout_id}` | Returns a workout only when owned by the caller. |
| `GET /v1/sync/workouts` | Pulls a bounded, resumable snapshot page for one authenticated account. |

The batch contract remains offline-first: clients generate durable UUIDs for
the batch and workouts. The server stores a hash of the accepted request and
returns the original receipt for an exact retry. Reusing a batch ID with
different contents, a reused device sequence number, an invalid device source,
or a workout ID owned by another device returns `409`/`422` rather than
silently accepting inconsistent data.

### Authenticated companion pull protocol

`GET /v1/sync/workouts` is a separate, bearer-required pull protocol for a
future opt-in companion. It intentionally has no anonymous development
fallback, even if the narrowly scoped legacy workout compatibility switch is
enabled. The response contains at most 25 workouts (10 by default), a
`checkpoint`, and `has_more`.

Persist a page's canonical local transaction before storing its returned
`checkpoint`; send that checkpoint on the next request while `has_more` is
true. Pages use a server-assigned, per-account commit-serialized sequence and
a stable snapshot—not an activity timestamp or client UUID—so equal database
timestamps and concurrent uploads cannot skip a workout. An offline workout
uploaded by another device during a pull is delivered on a later pull instead
of shifting a page in progress. Checkpoints are opaque,
account-bound, HMAC-signed resume state, not credentials: a caller still
needs a valid bearer token, and a checkpoint from another account or a
tampered checkpoint receives the same generic invalid-checkpoint response as
a malformed one. Staging/production must set a unique
`NEURON_SYNC_CHECKPOINT_SECRET`; the development-only default is rejected in
those environments.

### Goals foundation

Goals always require a bearer token, even when the narrowly-scoped legacy
workout compatibility path is enabled. A goal belongs to the authenticated
account and has a kind (`workout_count`, `distance`, or `duration`), title,
target value/unit, optional activity filter and date, user-managed status, and
timestamps. Units are constrained to the underlying canonical workout fact:
`workouts`; `meters`/`kilometers`; or `seconds`/`minutes` respectively.

`current_progress` is read-only. It is calculated at request time from the
account's persisted workout rows only and names its source as
`account_workout_facts`; it does not infer readiness, HRV, VO₂, power, sleep,
or any other physiological metric. Completing a target does not silently
change its status—status remains a user-managed decision.

### Training-planning foundation

Training plans always require a bearer token and belong to the authenticated
account. A plan has a title, user-managed lifecycle status, inclusive start/end
dates, an optional linked goal, and timestamps. A linked goal must belong to
the same account; another account's plan or goal ID resolves as `404`.

Plans are deliberately bounded to 366 calendar days and 500 persisted sessions.
Each planned session is explicit: its UTC `scheduled_at`, activity type, at
least one target (duration and/or distance), descriptive effort label, optional
notes, and user-selected `planned`/`completed`/`skipped` status. Session times
must fall within the plan window; a plan window cannot be shrunk around an
existing session. List endpoints cap a response at 100 records and can filter
sessions with inclusive `start_date`/`end_date` UTC calendar bounds.

This layer does not generate training, match sessions to workouts, infer
physiology, or automatically change a plan/session status. Every create/update
is recorded in the privacy-aware audit trail without copying notes or health
data into audit metadata.

## Schema upgrades

`app.db.migrations` records revisions in `schema_revisions`. Current revisions
create/backfill `users`, add device lifecycle and request fingerprint columns,
record audit events, map legacy device `user_id` values to development
identities without touching existing workouts, and add the separate
account-owned `goals`, `training_plans`, and `planned_sessions` tables.

Fresh SQLite and PostgreSQL schemas include relational constraints. The legacy
SQLite upgrade is intentionally non-destructive; SQLite cannot add foreign-key
constraints to an existing table without rebuilding it. PostgreSQL receives
the missing foreign keys during the upgrade. Run schema upgrades as one
controlled deployment step for a multi-replica production rollout rather than
letting several replicas race their startup migrations.
