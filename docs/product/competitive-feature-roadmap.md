# Neuron product roadmap: independent training companion

**Status:** product direction, not a promise of competitor cloning  
**Updated:** 2026-11-01

The current implementation order, dependencies and next tickets are in the
[advanced feature implementation plan](advanced-feature-implementation-plan.md).
That plan supersedes the older phase ordering below; this document retains the
broader capability inventory and product principles.

Neuron should aim for **feature-equivalent outcomes and an original UI**, not
copied algorithms, coaching content, maps, competitor data, screenshots,
branding, wording, or visual assets. "Strava-like," "Runna-like," "Garmin-like,"
and "adidas Running-inspired" are useful shorthand for user needs; they are not
implementation specifications. Competitor APIs or data may only be used under
their terms and after explicit user authorization.

The product remains local-first: a person must be able to record, review, and
delete their own activity without an account or network connection. Cloud,
community, live sharing, and third-party data are opt-in additions.

## Reference set

These official pages identify capability categories worth evaluating; they do
not grant rights to copy a feature or its implementation.

- [Strava subscription feature overview](https://support.strava.com/en-us/articles/15402044-what-features-are-included-in-a-strava-subscription) covers segments, training analysis, routes, goals, and plans.
- [Strava Beacon](https://support.strava.com/en-us/articles/15401829-strava-beacon) is a useful safety-sharing reference; it also makes clear that live sharing needs cellular service.
- [Strava training zones](https://support.strava.com/en-us/articles/15401569-training-zones-on-strava) distinguishes HR, power, and pace inputs.
- [Strava's current running-plan transition](https://support.strava.com/en-us/articles/15401942-training-plans-for-runners) is an important scope caveat: new runner plans are now powered by Runna rather than treated as ordinary Strava subscription plans.
- [Runna plan creation](https://support.runna.com/en/articles/15443877-how-to-create-a-training-plan-in-runna) shows goal-, schedule-, and ability-based plan setup.
- [Runna adaptation rules](https://support.runna.com/en/articles/15231838-how-does-runna-build-your-training-plan-around-your-current-fitness) and [recovery planning](https://support.runna.com/en/articles/15272605-how-does-runna-build-recovery-into-your-training-plan) are references for explainable, user-controlled plan changes.
- [Runna training calendar](https://support.runna.com/en/articles/10137793-how-to-use-your-training-calendar) illustrates scheduling, moving sessions, and completion behavior.
- [Garmin Coach](https://www.garmin.com/en-GB/garmin-technology/garmin-coach/) is a reference for adaptive, device-informed plans.
- [Garmin training readiness](https://www.garmin.com/en-XD/garmin-technology/running-science/physiological-measurements/training-readiness/) shows that readiness depends on several lifestyle and sensor inputs, not GPS alone.
- [Garmin LiveTrack support](https://support.garmin.com/en-IN/?faq=HbqxxbiBGA3mDhlLX4GUw8&productID=125677&tab=) is a reference for account-backed live tracking and its safety limitations.
- [Garmin Connect+ launch material](https://www.garmin.com/en-US/newsroom/press-release/wearables-health/elevate-your-health-and-fitness-goals-with-garmin-connect/) distinguishes paid cloud/service features from Garmin's existing free Connect capabilities.

## Delivery rules

1. **Evidence before claims.** GPS can support route, timing, pace, and distance.
   A metric must display its inputs, missing-data state, confidence/limitations,
   and derivation version. Never turn absent HR, HRV, sleep, power, or elevation
   data into a physiological result.
2. **No emergency promise.** Live tracking or incident features are supplemental
   tools, never emergency services. They require clear service, battery, privacy,
   and failure-state disclosure.
3. **Consent is granular.** Recording, Health Connect, BLE sensors, contacts,
   route sharing, cloud sync, and community visibility each receive separate,
   revocable consent.
4. **Portable and erasable.** Before cloud/social launch, support export, local
   deletion, remote deletion, retention controls, and an account/data deletion
   flow.
5. **Original science and content.** Plans, coaching language, models, routes,
   and maps must be internally authored, openly licensed, or commercially
   licensed. High-stakes performance/recovery claims require an independently
   validated method and expert review.

## Capability matrix

| Capability outcome | Reference category | Delivery class | Neuron approach / gate |
| --- | --- | --- | --- |
| Record run, walk, ride; activity detail; history; PRs; local trends | core recorder / activity analysis | **Local-first** | Extend the existing native GPS and SQLite recorder; retain the current conservative data-quality rules. |
| Calendar, tags, distance/time/elevation goals, streaks, personal challenges | training log and goals | **Local-first** | Weekly local goals, private 28-day solo challenges, and an owner-authored Run/Walk/Ride calendar are present: completion is an explicit local-workout link; move/skip actions retain an audit trail; deleting linked history clears completion evidence without rewriting the plan. Solo challenge progress is recalculated from retained completed local workouts and is not a leaderboard, badge, or forecast. A completed workout can keep up to eight private owner-authored descriptive labels, which do not affect analytics or GPS data and are deleted with that local workout. Elevation goals, streaks, and shared challenges remain later work. |
| Structured interval workouts, prompts, lap targets, workout builder | Runna/Garmin-style workout execution | **Local-first** for phone; **sensor-dependent** for sensor targets | A small on-device library can now save and schedule neutral, manual Run/Walk/Ride outlines without controlling GPS. Build original playback, editing, and cues next; HR/power targets appear only when an authorized sensor supplies them. |
| Original beginner, 5K/10K/half/marathon templates and plan calendar | coaching plans | **Local-first** + **licensed/content dependent** | Publish only original or licensed templates reviewed by qualified coaches. A plan is guidance, not injury treatment. |
| Adaptive plan edits after missed/completed workouts | adaptive coaching | **Sensor-dependent** / **backend-dependent** for multi-device | Begin with transparent deterministic rules and user approval. Advanced adaptation needs clear inputs, revision history, experiments, and coaching/science review. |
| Pace, HR, and power zones; time-in-zone; effort distribution | advanced analysis | **Sensor-dependent** | Let users configure zones; label their source. Do not estimate HR/power from GPS. |
| Training load, fatigue trend, fitness trend, matched-route comparison | advanced analysis | **Sensor-dependent** + **validation-dependent** | GPS-only load remains a clearly limited activity estimate. HR/power-based models require versioned, validated methods and calibration. |
| VO2 max, race prediction, recovery/readiness, training status | Garmin-style physiology | **Sensor-dependent** + **licensed or validation-dependent** | Do not ship as a headline score until appropriate inputs (for example HR/HRV/sleep/power where applicable), an independently validated model, fairness testing, and safety review exist. Never use it as medical advice. |
| Maps, saved routes, offline route cache, elevation profile, navigation | route exploration | **Local-first** cache + **licensed/backend dependent** | Use a map/tile, geocoding, routing, and elevation provider under suitable terms. Ship record/review first; turn-by-turn and offline coverage need dedicated safety and licensing tests. |
| Personal route history / heatmap | route exploration | **Local-first** | Compute from private local data, with explicit export/share controls. Circular local privacy zones can now redact GPX points before sharing; a heatmap remains future work. |
| Segments, leaderboards, route matching, anti-cheat | social competition | **Backend-dependent** + **licensed/content dependent** | Create Neuron-owned segment geometry and ranking rules; never import/scrape competitor segments. Needs privacy zones, fraud handling, moderation, disputes, and scale testing. |
| Clubs, feed, kudos/comments, group challenges, coaching sharing | community | **Backend-dependent** | Requires account identity, privacy model, block/report controls, moderation operations, abuse response, and data portability. |
| Live location, safety contacts, check-in, incident flow | safety sharing | **Backend-dependent** + **licensed/provider dependent** | Explicit per-activity share session, expiring links, opt-in contacts, battery/network state, audit logs, and an SMS/push provider. State plainly that it is not emergency response. |
| BLE HR straps, footpods, power meters; Health Connect import | sensor ecosystem | **Sensor-dependent** + **platform dependent** | Implement consented ingestion, provenance, units, calibration, and missing-data states. Keep imports separate from native recordings until deduplication rules are proven. |
| Wear OS / Galaxy Watch8 | on-watch workout and sensor recording | **Present as an initial native app**; **sensor/platform dependent** | Local watch recording, HR, exercise steps/cadence, supported dynamics and SQLite history; physical Watch8 validation and opt-in phone transfer remain. See the [watch plan](wear-os-galaxy-watch8.md). |
| Zepp, iOS and web companion | multi-device ecosystem | **Later**; platform or optional backend dependent | Each device records locally. Transfer needs stable IDs, explicit consent, conflict/deletion policy and validation; direct watch/phone transfer must not require a web server. |
| GPX/FIT/CSV export and user-authorized import | data ownership | **Local-first**; format compatibility dependent | GPX export has an explicit owner-confirmed Android share path for recorded GPS coordinates only. Saved circular privacy zones are re-read and applied fail-closed before GPX creation, without changing the original workout. FIT/CSV and import remain planned. |

Classes can overlap. “Licensed or validation-dependent” means that engineering
work alone is insufficient: rights, qualified review, an evidence protocol, or
a defensible evaluation is required before release.

## Phased delivery

### Phase 0 — trustworthy foundation (release gate)

- Finish physical-device GPS, pause/recovery, background, battery, and
  no-network evidence for the existing standalone phone and Galaxy Watch8 apps.
  Watch validation is an immediate release gate, not a final-phase task.
- Add design tokens, accessibility baselines, localization-ready copy, error and
  empty states, privacy dashboard, export, and a deletion specification.
- Define canonical activity, workout, plan, sensor, and provenance schemas;
  version every derived metric.
- Establish product instrumentation that is opt-in and does not upload route or
  health data by default.

### Phase 1 — polished local training app

- Extend the existing Today, History, Plan, Progress and Settings phone UI and
  round-aware watch controls with accessible charts and workout execution.
- Continue the local goals, private solo challenges, explicit calendar, saved
  manual session outlines, personal labels, route privacy/redaction, and GPX
  export already underway; add expanded PRs, original structured-workout
  editing, and execution cues.
- Create original coaching templates with explicit intensity language and a
  visible edit/skip/replan flow. Keep direct self-reported exertion separate
  from sensor-derived analysis.

### Phase 2 — connected inputs and explainable analysis

- Add consented BLE sensor support and complete the bounded Health Connect
  ingestion design, including provenance and deduplication.
- Deliver HR/power/pace zones and time-in-zone with input availability states;
  add elevation and route analysis only with licensed map/elevation sources.
- Build transparent plan adaptation based on completed/modified sessions, with
  manual override and no readiness or injury claims.

### Phase 3 — opt-in companion, maps, and safety

- Ship authenticated encrypted sync, web companion, conflict resolution,
  export/remote deletion, and audit trails.
- Add licensed maps, route save/import/create, offline packages where permitted,
  and route privacy defaults.
- Add limited live sharing only after threat modeling, abuse controls, telemetry,
  expiry, contact consent, and provider failover testing. It remains explicitly
  supplemental to emergency services.

### Phase 4 — community and advanced coaching

- Launch private coach sharing and small groups before a public feed, clubs,
  challenges, or leaderboards; grow moderation and anti-cheat capabilities with
  each expansion.
- Develop Neuron-owned segments and rankings rather than reproducing a
  competitor’s data set or UX.
- Evaluate adaptive coaching and performance models through documented offline
  evaluation, human review, explainability, bias testing, and release gates.

### Phase 5 — validated premium-equivalent outcomes

- Only after sensor coverage and validation: optional performance estimates,
  recovery-oriented guidance, and training-status views with input lineage,
  uncertainty, and opt-out.
- Expand the validated Android/Wear OS foundation to Zepp, iOS and desktop using
  compatible local data and explicit synchronization contracts. Initial Watch8
  validation and user-controlled phone transfer are earlier priorities in the
  advanced implementation plan.
- Consider subscription packaging only for genuinely cloud- or service-costly
  features; core recording, local history, and basic analysis remain usable
  without a subscription.

## UI direction: activity-first, not an adidas Running clone

Use the broad qualities the user values in adidas Running—high energy,
immediate progress, simple recording flow, motivating milestones, and readable
activity cards—while creating an independent Neuron system:

- One obvious primary action on the home screen; recorder controls are large,
  reachable, legible in sunlight, and usable while moving.
- Calm, high-contrast data surfaces with progressive disclosure: headline
  distance/time/pace first, diagnostic charts and raw samples only on demand.
- A consistent original token set for type, spacing, color, motion, charts, and
  map treatment; no copied layouts, icons, illustrations, wording, gradients,
  or brand trade dress.
- Accessible by default: scalable text, screen-reader labels, contrast testing,
  non-color status cues, reduced motion, and low-data/offline states.
- Explain every score in place: input chips, “why this changed,” missing-sensor
  notices, and a path to inspect or delete the underlying local record.

## Definition of done for each feature

A roadmap item is not complete merely because a screen exists. It needs an
owner, user story, local/offline behavior, data lineage, privacy and deletion
behavior, accessibility acceptance criteria, adversarial/error states, test
coverage, device matrix evidence, and a rollout/rollback plan. Features with
sensor, safety, map, science, or community dependencies additionally need their
provider terms, consent copy, operational ownership, and validation evidence.
