# Neuron web workspace

The Next.js workspace is the future web companion for the Android recorder. It is intentionally reviewable before account synchronization is configured: clearly labelled sample data is never presented as live account data.

## Run

```bash
npm install
NEURON_API_URL=http://localhost:8000 \
NEURON_WEB_BEARER_TOKEN=dev:alice \
npm run dev
```

Copy [`.env.example`](.env.example) to `.env.local` for local setup. Both variables are read only by the Next.js server render:

- `NEURON_API_URL` defaults to `http://localhost:8000` for the local FastAPI service.
- `NEURON_WEB_BEARER_TOKEN` is the raw bearer credential (for example, the development-only `dev:alice`); do not include the `Bearer ` prefix.

Hosted production API URLs must use HTTPS (loopback `localhost` development is
the only HTTP exception), so a bearer credential is never sent over a public
plain-text connection.

Do not use a `NEXT_PUBLIC_*` name for either value. The browser receives rendered activity and goal facts plus connection state, never the bearer token. This repository does not deploy an OIDC provider or a browser login flow. A hosted application must resolve its own user session on the server and provide an appropriate short-lived bearer token there.

If `NEURON_WEB_BEARER_TOKEN` is absent, the workspace deliberately makes **no** `/v1/workouts`, `/v1/goals`, or `/v1/training-plans` request and opens in explicit sample review mode. This avoids quietly querying an authenticated aggregate endpoint without identity. Sample activities never become simulated saved goals or a simulated training calendar.

Run `npm run test:workspace` for the deterministic route-preview and
workout-timezone regression checks, then `npm run build` for the production
workspace build.

## Current API contract

The workspace currently reads these bounded endpoints from its server-render path:

```text
GET {NEURON_API_URL}/v1/workouts
GET {NEURON_API_URL}/v1/goals?limit=20
GET {NEURON_API_URL}/v1/training-plans?limit=12
GET {NEURON_API_URL}/v1/training-plans/{plan_id}/sessions?limit=50
```

It expects a JSON `WorkoutRead[]` response. Each activity must provide `id`, `device_id`, `source`, `activity_type`, `started_at`, `ended_at`, `duration_seconds`, `distance_meters`, `timezone`, `sample_count`, and a `samples` array. Samples may contain elapsed seconds plus optional heart rate, latitude, longitude, and accuracy.

The bounded goals read expects `GoalRead[]`. Each goal must provide its target definition (`kind`, `target_value`, `target_unit`), status, optional date, timestamps, and either `null` or a factual `current_progress` object. When present, progress must use the goal's target unit and the `account_workout_facts` source supplied by the API. The web client rejects a malformed list instead of silently treating it as an empty account.

The bounded training-plan read expects `TrainingPlanRead[]`, followed by a bounded
`PlannedSessionRead[]` request for each returned plan. The client validates each
plan's date-only range and each session's parent plan ID, timezone-aware
schedule, status, and explicit duration and/or distance target. A malformed or
unavailable nested session response makes the saved-plan view unavailable; it
never falls back to a decorative or generated weekly calendar. Plans are
read-only in this workspace and do not imply workout compliance or automatic
coaching.

The server-side client validates the usable fields defensively, sorts activities by `started_at`, and reports distinct connection states:

- connected — live activities are displayed;
- empty — the API responded successfully but has no activities, so clearly labelled sample data remains available for workspace review;
- configuration — no server token was supplied, the token cannot safely form a header, or the API URL is invalid; no API request is made and sample review remains available;
- auth required — a configured credential received `401` or `403`; no account activity is displayed and sample review remains available;
- unavailable — a configured authenticated request timed out, received another non-2xx response, or returned malformed data; sample review remains available.

The client sends `Authorization: Bearer <NEURON_WEB_BEARER_TOKEN>` only from the server component path for both reads. It does not fall back to anonymous reads, even when a local backend temporarily permits them for legacy development compatibility. Goals are read-only in this workspace: there is no create or edit control.

The workspace does not fabricate sleep, HRV, readiness, VO₂ max, race forecasts, or sensor-only running metrics. Those areas deliberately show their required data inputs until the corresponding APIs and models exist.
