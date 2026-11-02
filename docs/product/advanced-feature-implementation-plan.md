# Neuron advanced feature implementation plan

**Updated:** 1 November 2026 · **Status:** implementation in progress

Build an independent Android and Wear OS training companion, with Galaxy Watch8
as the first physical watch target. Recording, saved workouts and core analysis
must work without an account, a phone connection or a Neuron server. Web
synchronization comes later as an optional capability.

This document sets the implementation order for the next increments. It takes
precedence over the older phase ordering in the
[competitive feature roadmap](competitive-feature-roadmap.md), whose capability
matrix remains the broader product inventory. Milestones below describe the full
target; the implementation status here distinguishes delivered slices from open
work. No milestone is claimed complete on emulator evidence alone.

## Starting point

| Area | Implemented scope; current increment validation in progress | Still missing |
| --- | --- | --- |
| Phone experience | Local recorder/history; owner-authored native time/distance/manual stages and laps; gear assignment/mileage; weekly/monthly trends; explicit v1/v2 watch archive import, separate sensor plots and protected deletion | Automatic watch transfer, phone auto-laps, audio/HR targets, time-weighted sensor analysis and map navigation |
| Watch experience | Recorder/shortcuts, capability/permission screen, paged history, selected-workout deletion, v2 document export, sample summaries/custom HR zones, timed/distance intervals, manual/observed-distance auto-laps and Focus/Full display | Physical Watch8 validation, route storage, automatic transfer, precise screen-off cues and a complete pause/availability/quality ledger |
| Distribution | Self-contained phone/watch Preview APKs; see the increment's verification record for exact tests and hashes | Production signing, physical-device acceptance and distribution readiness |
| Connectivity | Independent recording; manual archive import on phone; watch export requires a compatible document destination | No automatic phone–watch transport; no enabled production web synchronization |

Implementation evidence and current build checks are in
[advanced local features](../test-plans/advanced-local-features.md).

The phone now lets an owner choose manual, time or distance targets for a saved
outline, review a separate execution copy and start it in the native recorder.
The saved outline remains unchanged. The watch builder creates independently
executable watch outlines; automatic plan transfer between devices remains open.
These are owner-authored sessions, not coach-reviewed training prescriptions.
Watch workout steps are not daily steps, step cadence is not cycling pedal
cadence, and the last recorded HR sample is not an average. See the
[preview evidence](../test-plans/preview-apks.md) and
[remaining advanced features](remaining-advanced-features.md).

## Delivery order

Every milestone ends with a reviewable increment, appropriate tests, an updated
feature inventory and fresh installable APKs for affected platforms. Physical
release gates may remain open while independent engineering proceeds; label
those builds as previews. Re-estimate effort after the first hardware and
transfer prototypes instead of promising calendar dates now.

| Milestone | User outcome and scope | Dependencies | Completion criteria |
| --- | --- | --- | --- |
| **M0 — dependable daily use** | Reliable phone/watch recording; capability and permission screen; actionable saving/recovery states; accessible layouts and buttons | Current preview; physical phone and Watch8 for device evidence | Start/pause/resume/save with denied sensors, screen off, another workout app, process loss and low storage; saved data survives reopening; interruptions are explicit; measure battery use over a representative long session |
| **M1 — portable, owned data** | Watch deletion/export, versioned workout and sensor records, safe migrations and import validation | M0 recorder invariants; may be developed alongside hardware testing | Delete only selected completed records; preserve active work; export/import round-trip with IDs, units, gaps and provenance intact; malformed imports rejected without partial writes |
| **M2 — phone–watch connection** | Explicitly send completed watch workouts to the phone; connection/transfer status, retry and unlink controls | M1; transport/privacy decision below | One phone activity after repeated transfers; interrupted chunks resume; acknowledge only after durable commit; unlink stops future transfers; source records remain until explicitly deleted |
| **M3 — guided workout execution** | Phone workout builder; independently running phone/watch player; timed/distance stages, repeats, warm-up/cool-down, manual laps, optional auto-laps, haptic/audio cues and supported targets | M1; M2 only for sending plans between devices | An owner-authored interval session completes offline; pauses exclude paused time; restart preserves stage/lap state; cues are not replayed twice; Skip/End are explicit; no heart-rate target without fresh authorized HR |
| **M4 — useful training analytics** | HR/pace/cadence charts, configurable zones, time in zones, lap comparisons, valid-record personal bests, weekly/monthly trends and gear mileage | M1; M2 for watch-data charts on phone; M3 for planned-versus-executed comparisons | Versioned calculations match fixtures; unknown/dropout intervals stay unknown; source, coverage and units are visible; edits/deletion recalculate affected summaries; imported duplicates do not inflate totals |
| **M5 — routes and navigation** | Watch GPS route recording, route import/export, saved routes, offline route line, off-course cues, return-along-recorded-route, elevation profile when supported | M0/M1; M2 for route transfer; map-data selection before basemaps | GPS gaps remain broken segments; screen-off route recording works; route privacy applies to exported data; offline/no-GPS/no-route states work; imported files are bounded and validated; provider rights permit chosen offline use |
| **M6 — training plans and adaptation** | Original beginner/5K/10K/half/marathon plans, race calendar, editable schedules and explainable suggestions after completed or missed sessions | M3/M4; coach-reviewed original or licensed content | A person can preview, accept, undo or reject a revision; edits retain plan history; missed sessions are not silently stacked; no readiness/injury claim derived from GPS alone |
| **M7 — additional inputs and advanced estimates** | Opt-in BLE HR straps first; supported cadence/footpods/power later; bounded Health Connect imports; optional sleep/HRV trends and research into training-load/recovery/performance models | M1/M4; hardware, consent and model-specific evidence | Sensor reconnection and source selection are explicit; overlapping imports are not double-counted; raw, estimated and self-reported values are distinguished; each physiological model passes its own validation gate before release |
| **M8 — optional web companion** | Larger-screen analysis/planning, explicit backup/sync, encrypted transfer, conflict handling, export and deletion | Stable M1/M2 contracts; opted-in identity and key/recovery design | Core phone/watch use still works offline; reconnect does not duplicate or resurrect deleted records; restore is tested; account deletion and key-loss behavior are documented and tested |
| **M9 — community and wider sport support** | Private coach sharing, clubs/challenges, Neuron-owned segments and rankings; optional live sharing; strength, hiking, swimming and multisport only where supported | M8 for shared services; permission, moderation and sport-specific work | Visibility/block/report controls work; rankings handle duplicates/synthetic sessions; live links expire; each sport has validated metrics and controls before it is advertised |

M3 and watch-local portions of M4 can progress while M2 is being validated. M5
can begin with local route recording/import before map licensing is selected.
M7 sensor-ingestion research can run alongside coaching work. Neither M8 nor
M9 is required to deliver a useful standalone training application.

## Architecture decisions before implementation

### One recorder per activity, with preserved sources

- Keep the phone's native foreground recorder and the watch's native Health
  Services recorder responsible for their own live sessions. UI navigation or
  JavaScript timers must not own recording or background workout cues.
- Evolve `packages/workout-schemas` with reviewed, versioned extensions. Watch
  archive v2 now preserves available immutable plan revisions, execution
  checkpoints, stage events, laps and automatic-lap settings alongside the
  existing session/sensor records; the phone still accepts v1. This remains
  insufficient as a complete watch-sensor interchange model. Add persisted
  availability/quality, reliable sample-clock mapping, pause/interruption events
  and routes without inventing missing history. Preserve old-client behavior
  while migrating deliberately.
- Store unavailable values as unavailable. Do not convert missing watch GPS
  into a route, calories into measured energy, or a last HR reading into an
  average. Derived summaries carry a calculation version and input coverage.
- Treat simultaneous phone and watch recordings as separate source activities.
  Show a possible-duplicate suggestion; do not fuse or delete them because their
  timestamps overlap. A later explicit linking operation must remain reversible.
- Keep imported watch data separate from the phone GPS recorder's live state.
  Transfer cannot start, stop or overwrite a recording implicitly.

### Transfer is an explicit product boundary

The existing standalone edition keeps its current permission and dependency
boundary. Prototype transfer in a separate connected build, off by default.
Phone and watch instances of that build need matching application identity and
signing; use explicit device confirmation and a visible disconnect control.

**Wear OS Data Layer is not a guarantee of Bluetooth-only delivery.** Its
transport can use Google-operated relays when Bluetooth is unavailable. A design
with no Neuron server is therefore different from a design with no external
relay. The connected-build consent and documentation must describe the actual
transport. If strict no-relay operation is required, keep automatic transfer
disabled and provide an explicit encrypted file export/import path through
owner-selected local destinations; validate watch file handoff before promising
that workflow. Do not invent an unsupported direct-socket workaround.
[Android Data Layer overview](https://developer.android.com/training/wearables/data/overview)

Prototype small completed-workout transfers first, with schema version,
sender/session identity, checksum, bounded chunks, durable receive staging and
acknowledgement. Retries must be idempotent. A transport acknowledgement does
not mean the app has saved a workout: send the final app acknowledgement only
after the receiver commits. Local databases remain authoritative, since Data
Layer is not the application storage system.
[Android data synchronization guidance](https://developer.android.com/training/wearables/data/sync)

Define delete-on-this-device versus delete-on-connected-devices explicitly.
Use deletion markers and revisions to prevent delayed transfers from restoring
removed records. Keep workout samples immutable in the first transfer version;
mutable notes, labels and exertion ratings require a separate revision/conflict
protocol. Do not reinterpret today's local-only metadata as automatically shared.

### Plans and execution are separate records

A saved plan has immutable revisions. A scheduled session references a revision;
an execution stores stage/lap events and the workout ID. Editing tomorrow's plan
must not change yesterday's completed workout. Phone-to-watch plan transfer is
a separate M2/M3 increment from watch-to-phone completed-activity transfer.

Native time/distance execution is implemented on both recording devices, with
manual stage advance and laps. Keep contract fixtures for Kotlin and TypeScript
and validate recovery and saved boundaries before closing M3. Progress and
haptics follow native observations, so GPS or Health Services batching can delay
a cue; a UI timer does not make that cue precise. Add optional HR targets only
after capability, freshness and zone configuration are available. Preserve
existing strict GPS split rules; lap calculations must represent
discontinuities explicitly.

### Analytics grow from measurements

Begin with descriptive charts and configurable zones. Track known coverage
separately from active duration; do not carry a stale HR value across a dropout.
Define a bounded interpolation policy before computing time-weighted summaries.
Separate HR, cadence, GPS and other quality rules rather than assuming one
sensor's availability proves another's.

Keep today's exertion check-in as self-reported metadata. Any future effort-load
model using that input needs a new documented interpretation and explicit
product choice. HRV, VO2 max, recovery, readiness and race predictions are
separate research items, each requiring suitable inputs, a versioned method,
calibration, uncertainty and independent validation. Their absence must not
block ordinary recording, goals or structured workouts.

Health Services support varies by device, exercise and firmware, so discover
capabilities rather than enabling every sensor card globally.
[Health Services recording guidance](https://developer.android.com/health-and-fitness/health-services/active-data)

Samsung-specific sensor integrations are separate optional work. Confirm each
API/device capability and obtain any required distribution approval tied to the
package and signature before shipping it. Do not promise access to Samsung's
own scores merely because the watch displays them.
[Samsung SDK distribution process](https://developer.samsung.com/health/sensor/process.html)

## First implementation batch

These tickets remain the scope of the first batch. Current implementation covers
parts of M0/M1/M3/M4; none of those complete milestones is closed.

| Slice | Current state | Remaining acceptance |
| --- | --- | --- |
| NEU-001 | [Physical validation checklist](../test-plans/watch8-acceptance.md) prepared | Physical phone/Watch8 hardware evidence, battery and firmware measurements |
| NEU-002 | Capability/permission screen and pending-command feedback implemented | Hardware, large-font/accessibility and failure-matrix acceptance |
| NEU-003 | Confirmed terminal-only deletion, paged history and bounded JSON export implemented | Watch document-provider handoff on physical hardware; encrypted portable archive |
| NEU-004 | Archive v1 compatibility plus v2 immutable outlines, execution/checkpoints, stage events and manual/automatic laps; shared Kotlin/TypeScript fixtures and watch player persistence implemented | Archive pause/availability/quality ledger, routes and complete interchange acceptance |
| NEU-005/006 | Separate phone import store has idempotent commit, conflict rejection, deletion markers and matching v1/null-execution enrichment | Connected build, consent, actual transport, chunk resume, receipt/acknowledgement and a versioned execution-update policy |
| NEU-007 | Native phone target builder/player and watch intervals/repeats; manual skip/laps, watch observed-distance auto-laps and saved transition haptics implemented | Phone auto-laps, audio/HR targets, plan transfer and physical screen-off/recovery acceptance |
| NEU-008 | Watch sample summaries/custom zone sample counts, phone imported sensor plots, local gear mileage and calendar trends implemented | Persisted availability/pause/quality ledger, time-weighted zones/averages and quality-qualified comparative analytics |

The current manual archive is **plaintext** and is not the encrypted transport
planned for portable data. Version 1 contains terminal summaries and unclassified
sensor samples; version 2 also includes available execution/lap records. Neither
contains routes or a pause/availability/quality ledger. A compatible watch
document provider is required; automatic export to the phone is not implemented.
Workout cues can be delayed by native update batching. These limits keep
M1/M2/M3 acceptance open.

### Current local-feature increment

The following code is implemented; final integrated test/build evidence and new
APK checksums belong in the verification documents after validation completes.
No hardware, battery or production-readiness claim follows from implementation.

| Slice | Implemented behavior | Boundaries and remaining checks |
| --- | --- | --- |
| Phone target player | Review manual/time/distance targets as an immutable execution copy; native foreground recorder owns stage progress, manual laps/skip, persisted checkpoints and transition haptics | Location permission required; cues depend on native GPS observations and may be delayed; outline completion keeps recording running; recovery, clear-history and packaged-device acceptance remain release checks |
| Watch auto-laps | Optional distance target for the next workout; observed boundaries preserve manual/automatic provenance; a manual lap starts the next distance target | Off by default; a delayed batch creates one observed lap, not interpolated crossings; counter gaps/resets, pause changes and reconnection need a fresh baseline; affected lap distance stays unknown |
| Gear tracking | Explicit footwear/bicycle assignment to a compatible completed phone workout; create/edit, retire/reactivate and confirmed removal; one assigned item per workout; paged indexed queries derive current mileage from canonical records | Imported watch copies are excluded; deleting a workout removes its contribution; gear removal preserves workouts; an optional owner-entered prior-distance baseline stays separately labelled; no replacement-life or injury claim |
| Calendar trends | Run/walk/ride totals for 12 Monday-based weeks or 6 calendar months, with distance, active recording time and activity count | Local calendar boundaries; current period is partial; completed phone records only; imported watch copies, future/invalid records and conflicting duplicates cannot inflate totals; no physiology or coaching inference |
| Watch archive v2 | Available immutable outline revision, execution state, stage events, laps and auto-lap setting survive bounded export/import; v1 remains readable | A checkpoint may lag the terminal summary; unknown sensor quality stays unknown; matching v1 or v2 null-execution imports can gain execution details; non-null execution is immutable |
| Display and data efficiency | Watch Focus/Full views, changed-text rendering, scroll-preserving refresh, lifecycle-bound observers, minute-boundary static clocks and prepared batch inserts; memoized phone panels/plots, indexed pages and single-pass archive preparation | Recording-page freshness checks remain; durable writes and deletion safeguards must be preserved; host benchmarks are algorithm evidence, not measured Watch8 battery or thermal results |
| Packaging | Watch Preview/Release enable R8 and resource shrinking; preview script retains available watch mapping; device-specific phone APK packaging is part of validation | Build/inspect and smoke-test the exact optimized artifacts; record ABI compatibility, permissions, signatures, sizes and new hashes; preview test signing does not satisfy production distribution |

Phone distance stages restart from a fresh reliable GPS baseline after a pause,
interruption or unreliable segment; affected lap distance stays unavailable.
Active time excludes the native pause/recovery ledger. The player does not
change the stricter eligibility rules for completed GPS split detail.

**Import checkpoint limitation:** enrichment is allowed only when the existing
import has no execution record and the session/sensor data matches. Once a
non-null execution is imported, a later differing execution is rejected, even
when it changes only from `checkpoint` to a completed `ended` record. Deleting
that imported copy retains a deletion marker and does not enable re-import as a
workaround. A deliberate revision/update protocol is still needed; the UI must
keep an incomplete checkpoint distinguishable from a final execution.

Validation for this increment includes domain and SQLite deletion/rollback/
paging cases, shared archive v1/v2 fixtures and immutable-conflict tests, native
phone/watch execution and migration checks, and installed Preview smoke tests.
Run repeatable metadata/archive/SQLite benchmarks separately from package-size
comparisons. Inspect both final manifests and the bundled phone JavaScript,
verify release-like signing/identity and keep watch R8 mapping with its APK.
Record exact commands, results and artifact hashes only after those checks
finish. Physical phone/Watch8 screen-off, cue timing, sensor and battery gates
remain on the [device checklist](../test-plans/watch8-acceptance.md).

Original ticket acceptance scope:

| Ticket | Deliverable | Evidence needed |
| --- | --- | --- |
| NEU-001 | Phone/Watch8 recording and battery test matrix; record firmware and supported metrics | Physical run/walk/ride, screen-off, permission loss, competing session, interruption and low-storage results; emulator results remain separate |
| NEU-002 | Watch capability/permission screen and clearer command/save progress | Available/unavailable states, repeat taps, denied permission, retry after failure, large-font and round-screen checks |
| NEU-003 | Watch completed-history deletion and export format | Confirmed deletion preserves active work and sample integrity; export round-trip; cancel leaves data intact |
| NEU-004 | Versioned activity/sensor/plan contracts and migration fixtures | Kotlin/TypeScript agreement, sample-clock boundaries, null/quality cases, rollback on malformed payloads and old-client compatibility |
| NEU-005 | Connected-build transport spike and consent design | Actual Bluetooth/disconnection behavior, relay disclosure, identity/signature checks and documented go/no-go decision |
| NEU-006 | Completed-workout transfer with durable receipt and acknowledgement | Duplicate, truncated, reordered, corrupt, interrupted and deleted-record scenarios |
| NEU-007 | First independently executable structured session | Editable time/distance stages, pause/resume, manual lap/skip, haptics, screen-off operation and recovery without duplicate cues |
| NEU-008 | First sensor-analysis detail screen | Actual HR/cadence samples, configurable HR zones, coverage/gap display and verified summaries; phone presentation follows successful watch import |

Start NEU-001/002 and NEU-004 together. NEU-003 precedes transfer rollout;
NEU-005 can prototype alongside the contract, but NEU-006 depends on both.
NEU-007/008 can build on the contract without waiting for web work. If physical
hardware is unavailable, continue the independent code and fixture work while
leaving the physical acceptance gate explicitly open.

## UI and release acceptance for every increment

- Use the current Neuron ink/lime design system across both apps. The phone
  organizes complexity; the watch prioritizes glanceable metrics and reachable
  controls. Add customizable workout pages, a quick-start Tile and supported
  complication entry points after their actions and lifecycle are implemented.
- Preserve large touch targets, scalable type, TalkBack labels, round-screen
  safe areas and rotary navigation. Test loading, denied, empty, stale, saving,
  failure and offline states, not just a populated happy-path screen.
- Core actions must finish without a network. Sensor absence should remove only
  dependent metrics. No placeholder control should be presented as working.
- Test storage migrations, recovery, permissions and meaningful numerical
  cases. Use real-device checks for sensors, background behavior and battery;
  synthetic emulator data is development evidence only.
- Keep preview APKs separate from production identity/signing. Publish the
  implementation status, limitations, exact APK checksums and installation
  instructions with each review build. Choose one production signing strategy
  for both platforms before connected distribution.
