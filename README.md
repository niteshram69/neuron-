# Neuron

Neuron is an Android and Wear OS, local-first fitness application. A phone can record,
store, review, and analyse its own workouts without an account, an internet
connection, or a Garmin/Coros-style cloud service. The phone is the source of
truth; a web/API service is an optional future synchronization destination, not
a prerequisite for using the app.

## Local-first architecture

- The React Native interface reads the user's workout history from on-device
  SQLite.
- A native Kotlin foreground location service owns active GPS collection and
  keeps a crash-safe native point buffer while the React Native runtime is not
  available.
- Deterministic on-device calculations derive route, distance, elapsed and
  active recording time, pace/speed, splits, and activity/training trends from the data
  actually recorded on the phone.
- A completed workout can optionally keep a direct 1–10 self-reported exertion
  check-in. It is shown separately from GPS/effort load and never becomes a
  heart-rate, recovery, readiness, or medical claim.
- A completed workout can also keep up to eight private owner-authored labels.
  They are local descriptive metadata only: never GPS data, analytics input,
  a GPX field, a calendar signal, or an inferred health/performance claim.
  They are removed with that local workout if its history is cleared.
- Optional private 28-day personal challenges reuse the on-device goal engine.
  They count only retained completed workouts in their fixed local time window;
  they have no leaderboard, badge, sharing, performance forecast, or
  physiology claim. Clearing history can change their derived progress without
  deleting the owner’s challenge definition.
- A completed local workout can be exported as an explicitly confirmed GPX
  share containing only recorded GPS coordinates and eligible timestamps. The
  phone re-reads saved local route-privacy zones before export and redacts
  matching points without changing the original workout. It removes its
  temporary cache copy after the system share sheet returns; a destination
  selected by the owner may retain its own copy.
- An on-device calendar keeps owner-authored Run, Walk, and Ride intentions.
  Completion requires an explicit link to one completed local workout; moving
  and skipping are recorded locally rather than inferred from GPS. Clearing a
  linked workout also clears its calendar completion ID/time while retaining
  the separate plan and reschedule audit data.
- A small local saved-session library can add neutral, manual-stage Run, Walk,
  or Ride outlines to that calendar. It has no session player, automatic GPS
  controls, pace/effort targets, or adaptive coaching behavior. The current
  interface retains a template while calendar history references it; this is a
  workflow guard rather than a database-level relationship.
- Completed workouts remain usable offline indefinitely. No background server
  is needed to finish or review a workout.
- Health Connect is an optional Android data source, never a requirement for
  recording. It is excluded from the standalone release; the separate
  `healthImport` edition contains only consent and bounded preview groundwork,
  not a completed import feature.

The future web application is a companion: a user can explicitly enable an
encrypted, signed, idempotent sync from their local workout store, then view the
same records elsewhere. It must never make the mobile app depend on a remote
service or silently export health data. The current FastAPI project is a local
development sync proof of concept, not the Android application's required
backend.

## Honest analytics boundaries

Neuron can calculate only what its inputs support. GPS can provide route,
distance, timing, and pace, subject to signal quality. Heart rate, HRV, sleep,
cycling power, recovery/readiness, VO2 max, and race predictions require
appropriate user-authorized sensor data and a validated method; they must be
shown as unavailable rather than invented when that data is absent. GPS is also
less reliable indoors, under dense cover, and during poor satellite reception.
An optional self-reported exertion score is exactly that: a person’s direct
post-workout check-in, not an inferred physiological metric.

## Repository layout

```text
apps/                 User-facing applications
  web/                Optional companion analytics workspace
  mobile/             Standalone Android-first Expo / React Native application
  wear-os/            Native Kotlin watch recorder (Galaxy Watch8 validation target)
  zepp-os/            Zepp Mini Program + side service (planned)
backend/              Optional development/future synchronization API
packages/             Shared contracts, schemas, and design tokens
infrastructure/       Local Docker and deployment material
docs/                 Decisions, device matrix, API docs, and test plans
```

## Run Android locally (no API required)

The independent [Wear OS app](apps/wear-os/README.md) adds on-watch exercise
recording and capability-gated heart rate, cadence and steps. Phone/watch sync
and physical Galaxy Watch8 certification remain future work; see the
[watch delivery plan](docs/product/wear-os-galaxy-watch8.md).

The Android app can be started and exercised entirely locally. Do not start the
backend for recording, local history, or local analytics:

```bash
source scripts/android-env.sh
scripts/run-android-emulator.sh

cd apps/mobile
source ../../scripts/android-env.sh
ANDROID_SERIAL=emulator-5554 npm run android
```

Development uses Metro to deliver the JavaScript bundle to a development build;
that is different from the product requiring a remote server. A packaged Android
release continues to operate with the device's local data store. The emulator
`standaloneDebug` build intentionally has Metro networking and is not the
distributable privacy artifact; verify no-network and permission claims only
against a freshly assembled `standaloneRelease` APK.

## Optional local sync API

```bash
cd backend
python3 -m venv .venv
. .venv/bin/activate
pip install -e '.[dev]'
uvicorn app.main:app --reload
```

The development default is SQLite at `backend/neuron.db`; it lets the proof of concept run without Docker. To use Postgres and Redis, copy `.env.example` to `.env` and run:

```bash
docker compose up --build
```

Open `http://localhost:8000/docs` for the interactive API documentation. Run tests with `pytest` from `backend/`. This service is useful for testing synchronization and the eventual web companion, but it is not needed for standalone Android use.

## Android emulator

The project-local Android SDK and JDK are configured through `scripts/android-env.sh`. Once the `neuron_api_35` AVD has been provisioned, boot it with:

```bash
source scripts/android-env.sh
scripts/run-android-emulator.sh
```

For a headless environment, use `NEURON_EMULATOR_HEADLESS=1 scripts/run-android-emulator.sh`.

Start the Android application from `apps/mobile` using `npm run android`; it does
not need the API. The optional backend can be explored separately with
`uvicorn app.main:app --host 0.0.0.0 --port 8000` and authenticated development
requests such as `Authorization: Bearer dev:alice`. The standalone mobile app
does not contain an anonymous or environment-token sync path.

## Current boundaries

- A person can use the Android recorder without an account. Any future sync
  identity and key management must remain opt-in and user-controlled.
- The native Android GPS service is the supported robust-recording path; it
  still needs real-device validation across Android versions and vendor battery
  policies.
- Health Connect import is excluded from the standalone release. A separate
  experimental `healthImport` Android flavor contains the Health Connect client
  and a preview-only native bridge for explicit `READ_EXERCISE` consent,
  availability checks, and one bounded recent-session metadata page. It has no
  UI caller and does not persist, merge, upload, sync, or analyse Health
  Connect records. `npm run android` continues to build the standalone flavor.
  Any future import must be explicitly consented and must not turn unavailable
  sensor data into measurements.
- Wear OS has a native standalone preview; physical Galaxy Watch8 validation
  and phone transfer remain pending. Web synchronization, Zepp and iOS are
  later companion work. Hardware capabilities need validation before promising
  feature parity.

The first concrete delivery checklist is in [docs/test-plans/poc-acceptance.md](docs/test-plans/poc-acceptance.md).
For each physical-device candidate, capture reproducible results using the
[standalone release evidence record](docs/test-plans/standalone-release-evidence.md).

The feature-equivalence roadmap—including what can be local-first, what needs
sensor evidence, and what requires backend, licensing, or clinical/scientific
validation—is in [docs/product/competitive-feature-roadmap.md](docs/product/competitive-feature-roadmap.md).

The next implementation milestones, dependencies and actionable tickets are in
the [advanced feature implementation plan](docs/product/advanced-feature-implementation-plan.md).
