# ADR 002: Isolate Health Connect import from the standalone recorder

**Status:** Accepted for the optional import phase  
**Date:** 2026-10-09

## Context

Neuron's primary Android product records GPS workouts and calculates its core
metrics on the phone without an account or a remote service. Health Connect can
provide user-authorized records from other apps, but it is sensitive data,
depends on Android/provider availability, and must not silently alter the
standalone product's permissions or data semantics.

Health Connect is available as a framework feature on Android 14+ and requires
its provider on older supported devices. Android's guidance also requires
per-data-type permissions and an exported privacy-rationale path. See the
[official setup guide](https://developer.android.com/health-and-fitness/health-connect/get-started)
and [availability guide](https://developer.android.com/health-and-fitness/health-connect/availability).

## Decision

Use separate Android product flavors and application identities:

| Flavor | Application ID | Purpose |
| --- | --- | --- |
| `standalone` | `com.neuron.fitness` | Default local-first recorder; no Health Connect permission, client dependency, bridge, or provider query. |
| `healthImport` | `com.neuron.fitness.healthimport` | Experimental, explicitly installed import edition. It contains only the narrow `READ_EXERCISE` consent, availability, and bounded metadata-preview groundwork; it does not import or persist records. |

The `MainApplication` calls a flavor-provided `VariantNativePackages` seam.
The standalone source set returns no Health Connect package, so a standalone
APK cannot acquire a Health Connect class reference as an incidental native
registration.

The initial eventual import must be read-only and user initiated. The current
native groundwork requests `READ_EXERCISE` only after an explicit caller starts
the system consent flow. It re-checks that grant before each read and returns at
most one 30-day, foreground-only metadata preview page. It neither persists nor
labels those previews as imports. It must not request route, heart-rate, sleep,
HRV, history, background-read, or write permissions by default.

## Permission ladder

| Explicit action | Permission | Bound |
| --- | --- | --- |
| Import recent exercise sessions | `READ_EXERCISE` | Foreground, user initiated, permitted recent window only. |
| Import a selected third-party route | `READ_EXERCISE_ROUTES` | Separate route-specific consent. |
| Include workout heart rate | `READ_HEART_RATE` | Actual imported samples only. |
| Recovery research | Sleep/HRV/resting-HR reads | Separate consent and a validated model first. |
| Older history | `READ_HEALTH_DATA_HISTORY` | Separate high-sensitivity request. |

This follows the Health Connect data-type and read-restriction guidance; the
app must re-check grants before every read because a user can revoke them at
any time.

## Data integrity rules

Imported records must not masquerade as Neuron-native GPS workouts. A future
import ledger will retain at least record type, Health Connect record ID, data
origin package, client record ID/version, last-modified time, local projection,
and deletion state. It will also retain a per-type changes token.

- Identity is `(record_type, health_connect_id)` plus origin metadata.
- Never auto-merge an imported session and a native session merely because
  their times or distances look similar; surface any possible duplicate.
- Persist an import page and its next changes token atomically. A crash replays
  idempotently instead of losing a change.
- A revoked permission stops future imports; it does not delete already
  imported data. Removal is a separate explicit user action.
- Imported values can contribute only to analytics whose actual source fields
  are present. Missing HRV, sleep, power, route, or heart-rate data remains
  unavailable.

## Consequences

- The default Android release keeps its strict local-only privacy boundary.
- The health-import edition is a separate user choice and therefore needs its
  own device, consent, provider-availability, revoke, deduplication, and crash
  recovery acceptance tests before it can be distributed.
- The present health-import bridge is intentionally not wired to a user screen
  or the local workout database. A ledger, explicit selection UX, deduplication,
  deletion semantics, and end-to-end acceptance evidence remain prerequisites
  for calling any future behavior an import.
- The two application identities have separate app-private storage. Any future
  migration between them must be explicit and user controlled, never a silent
  cross-app transfer.
