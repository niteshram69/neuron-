# Remaining advanced features

Updated: 1 November 2026. This inventory separates implemented scope from open
engineering and physical acceptance. It complements the
[milestone plan](advanced-feature-implementation-plan.md); it does not advertise
competitor parity or treat unavailable sensor values as measurements.

## Implementation currently being validated

| Slice | User outcome | Acceptance |
| --- | --- | --- |
| Native phone workout player | Start an owner-authored saved outline; time/distance stages, skip/laps and durable execution independent of JavaScript | Native tests, recovery/deletion checks, packaged emulator run |
| Watch auto-laps and display choice | Optional measured-distance laps with manual/automatic provenance; Focus/Full workout views | Pause/reset/gap/restart tests; no invented crossing times; packaged emulator run |
| Gear and calendar trends | Explicit completed-workout gear assignment, retirement/removal, current mileage and weekly/monthly descriptive history | Domain tests, SQLite rollback/deletion/paging tests, UI run |
| Archive version 2 | Preserve lap/outline checkpoints and permit a matching version-1 import to gain these details | Shared Kotlin/TypeScript fixture, strict bounds, immutable conflicts and deletion markers |
| Performance and packaging | Avoid duplicate archive parsing, memoize bounded plots, index paged queries, reduce idle watch refresh and batch SQL overhead, smaller device-specific APK | Reproducible host/SQLite benchmarks, tests and artifact inspection; physical battery test still open |

## Still open after this increment

| Area | Remaining feature | Dependency or evidence needed |
| --- | --- | --- |
| Recording reliability | Full real-phone/Watch8 permission-loss, competing-workout, low-storage, restart and battery matrix | Physical devices and firmware-specific results in the [checklist](../test-plans/watch8-acceptance.md) |
| Data ownership | Encrypted portable archives; saved sample accuracy/availability and pause/interruption ledger; complete exports including routes | Versioned extension, migration/rollback tests, cryptographic key/passphrase UX and usable watch destination |
| Phone–watch connection | Opt-in connected builds, pairing confirmation, transfer status, bounded chunk resume, durable acknowledgement, unlink and deletion policy | Matching identities/signatures, explicit transport disclosure and paired-device tests; Data Layer can use Google relays |
| Workout execution | Phone-to-watch outline transfer, precise screen-off cue evaluation, audio prompts, auto-laps on phone, fresh-HR targets and automatic lap settings beyond measured distance | Transfer contract, sensor capability/freshness, native lifecycle tests and physical cue timing |
| Watch entry points | Quick-start Tile, supported complications and physical Watch8 shortcut acceptance | Platform entry-point implementations and round-screen/hardware tests; published app shortcuts already exist |
| Sensor analysis | Time-weighted HR/cadence, active-time coverage and time in zones; planned-vs-executed comparison across devices | Reliable pause/availability/quality ledger and explicit gap policy; sample counts alone are insufficient |
| Personal bests | Quality-qualified sensor/route best efforts across imported/linked activities and richer lap comparisons | Preserve existing conservative GPS rules, explicit source linking and duplicate/deletion handling |
| Routes | Native watch GPS route persistence, GPX/route import, saved routes, offline route line, off-course cues and return along recorded route | Sensor/location lifecycle, bounded parsers, gap-preserving geometry and privacy controls |
| Offline maps | Downloadable basemaps, map regions/storage controls and supported elevation profiles | Chosen map source/licence, offline rights, storage/attribution and route tests |
| Coaching | Original or licensed beginner/5K/10K/half/marathon plans; editable race calendar and explainable, reversible adaptation | Coach-reviewed content and plan revision history; no GPS-only readiness/injury claim |
| Additional sensors | Opt-in BLE HR straps, later cadence/footpods/power and explicit source/reconnection controls | Compatible hardware, permissions, overlap policy and protocol tests |
| Health history | Bounded consented Health Connect import, sleep/HRV trends and daily activity | Optional product boundary, data permissions, provenance and duplicate handling; core recorder remains independent |
| Physiological estimates | VO2 max, readiness, recovery, race predictions and advanced training-load models | Suitable authorized inputs plus versioned methods, calibration, uncertainty and independent validation |
| Samsung-specific data | Any raw/proprietary sensor integration or Samsung-derived score | Documented API support and any required approval; Watch8 ownership does not grant access to Samsung scores |
| Web companion | Opted-in identity/key recovery, encrypted backup/sync, pull/conflict resolution, restore and deletion | Stable device contracts, account/key design and end-to-end recovery tests |
| Community | Coach sharing, clubs, shared challenges, owned segments/rankings and optional expiring live links | Optional backend, visibility/block/report controls, moderation and synthetic/duplicate handling |
| Additional sports | Strength, hiking, swimming and multisport | Per-sport capabilities, metrics, controls and physical validation |
| Production distribution | Private production signing, store/privacy disclosures, accessibility/localization and release acceptance | Owner-controlled keys and completed release gates; current APKs remain test-signed previews |

## Optimization limits

Optimization must preserve immediate durable recording, deletion protections and
unknown-data boundaries. Do not make a save appear successful before SQLite
commits, replace missing samples with estimates, poll raw sensors at high rate,
or hold the screen awake to obtain attractive timing results. Host benchmarks
measure specific algorithms, emulator tests measure behavior, and physical
devices measure battery/thermal behavior. Report these separately.

The standalone builds keep their no-INTERNET boundary. Connected transport is a
separate opt-in product choice. Android describes the Data Layer's routing and
supported use at [Data Layer overview](https://developer.android.com/training/wearables/data/overview).
Native exercise ownership follows [ExerciseClient guidance](https://developer.android.com/health-and-fitness/health-services/active-data).
