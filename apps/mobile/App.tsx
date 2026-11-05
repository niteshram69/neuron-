import * as Crypto from "expo-crypto";
import { WatchImportPanel } from "./src/components/WatchImportPanel";
import { PhoneWorkoutBuilder } from "./src/components/PhoneWorkoutBuilder";
import { PhoneWorkoutPlayerPanel } from "./src/components/PhoneWorkoutPlayerPanel";
import { GearPanel, TrainingTrendsPanel } from "./src/components/GearPanel";
import type { PhoneWorkoutPlan } from "./src/domain/phone-workout-player";
import * as Location from "expo-location";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  FlatList,
  PermissionsAndroid,
  Platform,
  Pressable,
  SafeAreaView,
  StatusBar as NativeStatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  clearCompletedWorkoutsAfterSafetyBufferCleanup,
  getRecordingWorkout,
  getWorkoutById,
  listCompletedWorkoutTags,
  listWorkoutSummaries,
  replaceCompletedWorkoutTags,
  saveWorkout,
  setCompletedWorkoutPerceivedExertion,
} from "./src/data/workouts";
import {
  ACTIVITY_TAGS_LIMITATION,
  MAX_ACTIVITY_TAG_LENGTH,
  MAX_ACTIVITY_TAGS_PER_ACTIVITY,
  addActivityTag,
  removeActivityTag,
} from "./src/domain/activity-tags";
import {
  deleteLocalGoalDefinition,
  listLocalGoalDefinitions,
  saveLocalGoalDefinition,
} from "./src/data/local-goals";
import {
  listTrainingCalendarEntries,
  mutateTrainingCalendarEntries,
  saveTrainingCalendarEntry,
} from "./src/data/training-calendar";
import {
  deleteCircularRoutePrivacyZone,
  listCircularRoutePrivacyZones,
  saveCircularRoutePrivacyZone,
} from "./src/data/route-privacy-zones";
import {
  deleteStructuredWorkoutTemplate,
  listStructuredWorkoutTemplates,
  saveStructuredWorkoutTemplate,
} from "./src/data/structured-workouts";
import { calculateLocalAnalytics, calculateLocalRoutePaceDetail } from "./src/domain/local-analytics";
import {
  evaluateLocalGoals,
  localGoalMetricLabel,
} from "./src/domain/local-goals";
import {
  LOCAL_PERSONAL_CHALLENGE_LIMITATION,
  LOCAL_PERSONAL_CHALLENGE_PRESETS,
  isLocalPersonalChallenge,
  localPersonalChallengeFromPreset,
} from "./src/domain/local-challenges";
import { locationBelongsToWorkout } from "./src/domain/location-ownership";
import { calculateLocalRouteSketchSegments } from "./src/domain/local-route-sketch";
import { WorkoutRouteMap } from "./src/components/WorkoutRouteMap";
import {
  MAX_PERCEIVED_EXERTION,
  MIN_PERCEIVED_EXERTION,
  perceivedExertionLabel,
} from "./src/domain/perceived-exertion";
import { decideNativeDrainPoint } from "./src/domain/native-drain-decision";
import {
  applyNativeClosedPauseLedger,
  nativeClosedPauseMilliseconds,
} from "./src/domain/native-pause-ledger";
import {
  decideNativeResume,
  needsNativePauseReconciliationBeforeResume,
} from "./src/domain/native-resume-decision";
import {
  addTrainingCalendarDays,
  clearTrainingCalendarCompletedWorkoutIds,
  completeTrainingCalendarEntry,
  createTrainingCalendarEntry,
  evaluateTrainingCalendarAdherence,
  getTrainingCalendarDay,
  isStructuredWorkoutReferenced,
  rescheduleTrainingCalendarEntry,
  scheduleStructuredWorkout,
  skipTrainingCalendarEntry,
  trainingCalendarDateFromInstant,
} from "./src/domain/training-calendar";
import {
  STRUCTURED_TEMPLATE_OUTLINE_KINDS,
  createLocalStructuredWorkoutOutline,
} from "./src/domain/structured-workout-outline-templates";
import {
  NativeWorkoutLocation,
  NativeWorkoutStatus,
  clearNativeWorkoutLocations,
  clearNativeWorkoutTerminalHandoff,
  clearNativeWorkoutExecution,
  getNativeWorkoutStatus,
  isNativeWorkoutEngineAvailable,
  isNativeWorkoutPlayerAvailable,
  pauseNativeWorkout,
  prepareNativeWorkoutExecution,
  readNativeWorkoutLocations,
  resumeNativeWorkout,
  startNativeWorkout,
  stopNativeWorkout,
  subscribeToNativeWorkoutLocations,
  subscribeToNativeWorkoutState,
} from "./src/services/native-workout-engine";
import { shareLocalGpxExport } from "./src/services/local-gpx-sharing";
import { CoordinateSample, LocalWorkout, LocalWorkoutSummary, WorkoutActivityType } from "./src/types/workout";
import type {
  LocalGoalDefinition,
  LocalGoalMetric,
  LocalGoalProgress,
} from "./src/domain/local-goals";
import type { LocalPersonalChallengePreset } from "./src/domain/local-challenges";
import type {
  TrainingCalendarEntry,
  TrainingCalendarMutationResult,
} from "./src/domain/training-calendar";
import type { CircularRoutePrivacyZone } from "./src/domain/route-privacy";
import type { StructuredWorkout } from "./src/domain/structured-workouts";
import type { StructuredTemplateOutlineKind } from "./src/domain/structured-workout-outline-templates";
import type { ActivityTag, ActivityTagSet } from "./src/domain/activity-tags";

const COLORS = {
  ink: "#172A2D",
  muted: "#668086",
  paper: "#F8F7F2",
  lime: "#D8FA63",
  teal: "#9ADFCF",
  moss: "#255D56",
  orange: "#FF7952",
  line: "#D7E2DE",
};

const ACTIVITY_LABELS: Record<WorkoutActivityType, string> = {
  running: "Run",
  walking: "Walk",
  cycling: "Ride",
};

type AppTab = "today" | "history" | "plan" | "progress" | "settings";
const APP_TABS: { id: AppTab; label: string; symbol: string }[] = [
  { id: "today", label: "Today", symbol: "◉" },
  { id: "history", label: "History", symbol: "≡" },
  { id: "plan", label: "Plan", symbol: "+" },
  { id: "progress", label: "Progress", symbol: "↗" },
  { id: "settings", label: "Settings", symbol: "⋯" },
];
const TAB_COPY: Record<AppTab, { title: string; subtitle: string }> = {
  today: { title: "Make your next move.", subtitle: "Your pace. Your space. Your next session." },
  history: { title: "Every session counts.", subtitle: "Your activities, routes and reflections, saved here." },
  plan: { title: "A little intention.", subtitle: "Make room for movement in the week ahead." },
  progress: { title: "See how far you go.", subtitle: "Your local activity, goals and personal milestones." },
  settings: { title: "Always in your hands.", subtitle: "Control your route privacy and the data on this phone." },
};

const MAX_ACCEPTED_ACCURACY_METERS = 100;
const GPS_REACQUISITION_CLUSTER_METERS = 50;
const NATIVE_STOP_TIMEOUT_MS = 5_000;
const NATIVE_STOP_POLL_INTERVAL_MS = 120;
const PERCEIVED_EXERTION_OPTIONS = Array.from(
  { length: MAX_PERCEIVED_EXERTION - MIN_PERCEIVED_EXERTION + 1 },
  (_, index) => MIN_PERCEIVED_EXERTION + index,
);

type WeeklyGoalPreset = {
  metric: LocalGoalMetric;
  target: number;
  shortLabel: string;
  title: string;
};

const WEEKLY_GOAL_PRESETS: readonly WeeklyGoalPreset[] = [
  { metric: "workout_count", target: 3, shortLabel: "3 sessions", title: "3 sessions this week" },
  { metric: "distance_meters", target: 10_000, shortLabel: "10 km", title: "10 km this week" },
  { metric: "moving_duration_seconds", target: 7_200, shortLabel: "120 min", title: "120 active min this week" },
];

type RecordedLocation = {
  /** Session ownership blocks late fallback callbacks from contaminating a newer workout. */
  sessionId: string;
  timestampMs: number;
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  nativeSequence?: number;
};

/** Whether a native buffer row reached canonical SQLite or must remain queued. */
type LocationAppendOutcome = "consumed" | "deferred";

type GpsOutlierCandidate = Pick<CoordinateSample, "elapsedSeconds" | "latitude" | "longitude" | "accuracyMeters">;

function finiteTimestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

function workoutStartedAtMs(workout: LocalWorkout): number {
  return finiteTimestamp(new Date(workout.startedAt).getTime()) ?? 0;
}

function boundedWorkoutTimeMs(workout: LocalWorkout, candidateMs: number): number {
  const startedAtMs = workoutStartedAtMs(workout);
  // Native recorder payloads are sanitized before buffering, but Expo or a
  // malformed bridge value can still be future-dated. Never let any candidate
  // advance elapsed time beyond this device's current observation.
  const observedNowMs = finiteTimestamp(Date.now()) ?? startedAtMs;
  const ceilingMs = Math.max(startedAtMs, observedNowMs);
  return Math.min(ceilingMs, Math.max(startedAtMs, finiteTimestamp(candidateMs) ?? startedAtMs));
}

function elapsedAt(workout: LocalWorkout, now = Date.now()): number {
  const atMs = boundedWorkoutTimeMs(workout, now);
  return Math.max(0, Math.floor((atMs - workoutStartedAtMs(workout)) / 1000));
}

function timingAt(workout: LocalWorkout, now = Date.now()) {
  const atMs = boundedWorkoutTimeMs(workout, now);
  const durationSeconds = elapsedAt(workout, atMs);
  const pausedAtMs = workout.status === "paused" && workout.pausedAt
    ? finiteTimestamp(new Date(workout.pausedAt).getTime())
    : null;
  const currentPauseSeconds = pausedAtMs !== null
    ? Math.max(0, Math.floor((atMs - pausedAtMs) / 1000))
    : 0;
  const pausedDurationSeconds = workout.pausedDurationSeconds + currentPauseSeconds;
  return {
    durationSeconds,
    pausedDurationSeconds,
    movingSeconds: Math.max(0, durationSeconds - pausedDurationSeconds),
  };
}

/**
 * A native recorder boundary is an upper limit on active time. Never replace a
 * missing or malformed native value with JavaScript's reconciliation time: a
 * bridge reload can occur long after Android paused, stopped, or lost service.
 */
function safeNativeBoundaryMs(
  workout: LocalWorkout,
  values: Array<number | null | undefined>,
  allowLocalRecordedFallback: boolean,
): number | null {
  const startedAtMs = workoutStartedAtMs(workout);
  const nowMs = Date.now();
  for (const value of values) {
    const candidateMs = finiteTimestamp(value);
    if (candidateMs !== null && candidateMs >= startedAtMs && candidateMs <= nowMs) return candidateMs;
  }

  if (!allowLocalRecordedFallback) return null;
  // A canonical route point is weaker than the native checkpoint, but it is
  // still a conservative local fact. Falling back to it (or workout start)
  // under-counts safely rather than treating delayed JS wake-up as recording.
  const lastElapsedSeconds = [...workout.samples]
    .reverse()
    .map((sample) => sample.elapsedSeconds)
    .find((elapsed) => typeof elapsed === "number" && Number.isFinite(elapsed) && elapsed >= 0);
  if (lastElapsedSeconds === undefined) return startedAtMs;
  return Math.min(nowMs, Math.max(startedAtMs, startedAtMs + Math.floor(lastElapsedSeconds * 1_000)));
}

function nativePausedOrStoppedBoundaryMs(workout: LocalWorkout, status: NativeWorkoutStatus): number {
  return safeNativeBoundaryMs(
    workout,
    [status.activeUntilMs, status.stoppedAtMs, status.transitionAtMs, status.lastRecordedAtMs],
    true,
  ) ?? workoutStartedAtMs(workout);
}

function nativeResumeBoundaryMs(workout: LocalWorkout, status: NativeWorkoutStatus): number | null {
  return safeNativeBoundaryMs(workout, [status.transitionAtMs, status.lastRecordedAtMs], false);
}

function nativePauseBoundaryMs(workout: LocalWorkout, status: NativeWorkoutStatus): number {
  return safeNativeBoundaryMs(
    workout,
    [status.pauseStartedAtMs, status.activeUntilMs, status.transitionAtMs, status.lastRecordedAtMs],
    true,
  ) ?? workoutStartedAtMs(workout);
}

/** Direct native transition timestamps are a monotonic stale-event fence. */
function nativeTransitionWatermarkMs(workout: LocalWorkout, status: NativeWorkoutStatus): number | undefined {
  const transitionAtMs = safeNativeBoundaryMs(workout, [status.transitionAtMs], false);
  if (transitionAtMs === null) return workout.nativeLastTransitionAtMs;
  const previous = finiteTimestamp(workout.nativeLastTransitionAtMs);
  return previous === null ? transitionAtMs : Math.max(previous, transitionAtMs);
}

function isStaleNativeActiveStatus(workout: LocalWorkout, status: NativeWorkoutStatus): boolean {
  const acceptedTransition = finiteTimestamp(workout.nativeLastTransitionAtMs);
  const incomingTransition = safeNativeBoundaryMs(workout, [status.transitionAtMs], false);
  return acceptedTransition !== null && incomingTransition !== null && incomingTransition < acceptedTransition;
}

/**
 * Rebuilds timing from a native activity boundary while consuming only pause
 * intervals that Android says have *closed*. Never call timingAt here for an
 * old open `pausedAt`: if Pause -> Resume -> Pause happened while JS was away,
 * that stale open range contains active time and must not be counted as pause.
 */
function timingWithNativeClosedPauseLedger(
  workout: LocalWorkout,
  status: NativeWorkoutStatus,
  boundaryMs: number,
  terminal: boolean,
) {
  const ledger = applyNativeClosedPauseLedger(
    {
      pausedDurationSeconds: workout.pausedDurationSeconds,
      nativePausedMsApplied: workout.nativePausedMsApplied,
    },
    nativeClosedPauseMilliseconds(status, terminal),
  );
  const durationSeconds = elapsedAt(workout, boundaryMs);
  return {
    durationSeconds,
    pausedDurationSeconds: ledger.pausedDurationSeconds,
    movingSeconds: Math.max(0, durationSeconds - ledger.pausedDurationSeconds),
    nativePausedMsApplied: ledger.nativePausedMsApplied,
  };
}

function nativePauseWatermarkAfterStatus(
  workout: LocalWorkout,
  status: NativeWorkoutStatus,
  terminal: boolean,
): number | undefined {
  const nativeTotalMs = nativeClosedPauseMilliseconds(status, terminal);
  if (nativeTotalMs === null) return workout.nativePausedMsApplied;
  const appliedMs = typeof workout.nativePausedMsApplied === "number" &&
    Number.isFinite(workout.nativePausedMsApplied) && workout.nativePausedMsApplied >= 0
    ? Math.floor(workout.nativePausedMsApplied)
    : 0;
  return Math.max(appliedMs, nativeTotalMs);
}

function isoAtMs(timestampMs: number): string {
  return new Date(timestampMs).toISOString();
}

function activityNoun(activityType: WorkoutActivityType): string {
  return activityType === "cycling" ? "ride" : activityType === "walking" ? "walk" : "run";
}

function distanceBetween(previous: CoordinateSample, next: CoordinateSample): number {
  if (
    previous.latitude === undefined || previous.longitude === undefined ||
    next.latitude === undefined || next.longitude === undefined
  ) return 0;

  const radius = 6_371_000;
  const radians = (value: number) => (value * Math.PI) / 180;
  const latitudeDelta = radians(next.latitude - previous.latitude);
  const longitudeDelta = radians(next.longitude - previous.longitude);
  const a = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(previous.latitude)) * Math.cos(radians(next.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return radius * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function formatDuration(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatDistance(distanceMeters: number): string {
  return `${(distanceMeters / 1000).toFixed(2)} km`;
}

function formatPace(distanceMeters: number, movingSeconds: number): string {
  if (distanceMeters < 20 || movingSeconds < 1) return "—";
  const secondsPerKilometre = Math.round((movingSeconds / distanceMeters) * 1000);
  return `${Math.floor(secondsPerKilometre / 60)}:${String(secondsPerKilometre % 60).padStart(2, "0")} /km`;
}

function formatActiveTime(totalSeconds: number): string {
  const minutes = Math.round(totalSeconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function formatLocalGoalValue(value: number, unit: LocalGoalProgress["unit"]): string {
  if (unit === "sessions") return `${Math.round(value)}`;
  if (unit === "meters") return formatDistance(value);
  if (unit === "seconds") return formatActiveTime(value);
  return "—";
}

function localWeekWindow(now = new Date()): { startsAt: string; endsAt: string } {
  // Goals use the device’s local calendar week (Monday through Sunday), then
  // persist the exact instant bounds. This makes the time zone boundary
  // inspectable instead of guessing at a server-defined week later.
  const startsAt = new Date(now);
  const dayOffset = (startsAt.getDay() + 6) % 7;
  startsAt.setDate(startsAt.getDate() - dayOffset);
  startsAt.setHours(0, 0, 0, 0);
  const endsAt = new Date(startsAt);
  endsAt.setDate(endsAt.getDate() + 6);
  endsAt.setHours(23, 59, 59, 999);
  return { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() };
}

function weeklyGoalFromPreset(preset: WeeklyGoalPreset, now = new Date()): LocalGoalDefinition {
  const window = localWeekWindow(now);
  // A preset is idempotent inside one device-local week. Tapping it again
  // edits the same local definition rather than duplicating it.
  const weekKey = window.startsAt.replace(/[^0-9]/g, "").slice(0, 8);
  return {
    goalId: `neuron-week-${weekKey}-${preset.metric}`,
    metric: preset.metric,
    target: preset.target,
    window,
    title: preset.title,
  };
}

function localGoalOutcomeText(progress: LocalGoalProgress): string {
  switch (progress.outcome) {
    case "achieved":
      return "Goal reached";
    case "missed":
      return "Window ended";
    case "not_started":
      return "Starts later";
    case "invalid":
      return "Needs attention";
    case "in_progress":
      return "In progress";
  }
}

function LocalGoalProgressCard({
  progress,
  kind,
  isSaving,
  onRemove,
}: {
  progress: LocalGoalProgress;
  kind: "goal" | "challenge";
  isSaving: boolean;
  onRemove: (definition: LocalGoalDefinition) => void;
}) {
  const completionPercent = Math.max(0, Math.min(100, Math.round((progress.completionRatio ?? 0) * 100)));
  const title = progress.definition.title ?? localGoalMetricLabel(progress.definition.metric);
  const completedValue = formatLocalGoalValue(progress.completedValue, progress.unit);
  const targetValue = progress.targetValue === null ? "—" : formatLocalGoalValue(progress.targetValue, progress.unit);
  return <View
    accessible
    accessibilityLabel={`${title}. ${completedValue} of ${targetValue}. ${localGoalOutcomeText(progress)}.`}
    style={styles.goalCard}
  >
    <View style={styles.goalCardHeading}>
      <View style={styles.goalCardCopy}><Text style={styles.goalCardTitle}>{title}</Text><Text style={styles.goalCardMetric}>{localGoalMetricLabel(progress.definition.metric)}</Text></View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove local ${kind} ${title}`}
        accessibilityState={{ disabled: isSaving, busy: isSaving }}
        disabled={isSaving}
        onPress={() => onRemove(progress.definition)}
        style={({ pressed }) => [styles.goalRemoveButton, (pressed || isSaving) && styles.pressed]}
      ><Text style={styles.goalRemoveText}>Remove</Text></Pressable>
    </View>
    <View style={styles.goalValues}><Text style={styles.goalCompleted}>{completedValue}</Text><Text style={styles.goalTarget}> / {targetValue}</Text></View>
    <View style={styles.goalProgressTrack}><View style={[styles.goalProgressFill, { width: `${completionPercent}%` }]} /></View>
    <View style={styles.goalStatusRow}><Text style={styles.goalStatus}>{localGoalOutcomeText(progress)}</Text><Text style={styles.goalPercent}>{completionPercent}%</Text></View>
  </View>;
}

/**
 * Calendar entries intentionally use the phone's civil day rather than a
 * server date. The explicit offset keeps that choice inspectable even if the
 * owner later travels or exports a plan.
 */
function deviceCalendarDate(now = new Date()): string {
  return trainingCalendarDateFromInstant(now, -now.getTimezoneOffset());
}

function formatCalendarDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", { weekday: "short", month: "short", day: "numeric" })
    .format(new Date(year, (month ?? 1) - 1, day ?? 1, 12));
}

function calendarEntryStatusText(entry: TrainingCalendarEntry, completedWorkoutStillLocal: boolean): string {
  if (entry.status === "scheduled") return "Planned";
  if (entry.status === "skipped") return "Skipped by you";
  if (entry.status === "rescheduled") return "Moved";
  if (entry.status === "completion_cleared") return "Completion evidence cleared with local workout history";
  return completedWorkoutStillLocal ? "Linked to local workout" : "Linked workout is no longer on this phone";
}

function calendarEntryStatusBadge(status: TrainingCalendarEntry["status"]): string {
  if (status === "completion_cleared") return "CLEARED";
  return status.toUpperCase();
}

function calendarEntryTitle(activityType: WorkoutActivityType): string {
  return `${ACTIVITY_LABELS[activityType]} session`;
}

function structuredOutlineLabel(kind: StructuredTemplateOutlineKind): string {
  return kind === "simple" ? "Open session" : "Flexible blocks";
}

function structuredOutlineDetail(template: StructuredWorkout): string {
  const stageCount = template.stages.length;
  return `${ACTIVITY_LABELS[template.activityType]} · ${stageCount} manual ${stageCount === 1 ? "stage" : "stages"}`;
}

type RoutePrivacyEndpoint = "start" | "end";

function routePrivacyEndpointCoordinate(
  workout: Pick<LocalWorkout, "samples">,
  endpoint: RoutePrivacyEndpoint,
): { latitude: number; longitude: number } | null {
  const samples = endpoint === "start" ? workout.samples : [...workout.samples].reverse();
  for (const sample of samples) {
    if (
      typeof sample.latitude === "number" && Number.isFinite(sample.latitude) && sample.latitude >= -90 && sample.latitude <= 90 &&
      typeof sample.longitude === "number" && Number.isFinite(sample.longitude) && sample.longitude >= -180 && sample.longitude <= 180
    ) {
      return { latitude: sample.latitude, longitude: sample.longitude };
    }
  }
  return null;
}

function activeRoutePrivacyZoneCount(zones: readonly CircularRoutePrivacyZone[]): number {
  return zones.filter((zone) => zone.enabled !== false).length;
}

function formatEffortPoints(points: number): string {
  return `${Math.round(points)} pts`;
}

function relativeDate(startedAt: string): string {
  const date = new Date(startedAt);
  return new Intl.DateTimeFormat("en-IN", { weekday: "short", month: "short", day: "numeric" }).format(date);
}

function OfflineRoutePreview({ samples, detail = false }: { samples: CoordinateSample[]; detail?: boolean }) {
  const width = detail ? 116 : 50;
  const height = detail ? 76 : 42;
  const segments = calculateLocalRouteSketchSegments(samples, width, height);
  if (!segments.length) return <View style={[styles.routePreview, detail && styles.routePreviewDetail, styles.routePreviewEmpty]}><Text style={styles.routePreviewEmptyText}>GPS</Text></View>;
  return <View accessibilityLabel="Local route sketch, not a map" style={[styles.routePreview, detail && styles.routePreviewDetail]}>
    {segments.map((segment, index) => <View key={`${segment.left}-${segment.top}-${index}`} style={[
      styles.routeSegment,
      { left: segment.left, top: segment.top, width: segment.length, transform: [{ rotate: `${segment.angle}deg` }] },
    ]} />)}
    <View style={styles.routeStartDot} />
  </View>;
}

function LocalWorkoutDetail({
  workout,
  onHide,
  onSetPerceivedExertion,
  activityTags,
  activityTagDraft,
  onActivityTagDraftChange,
  onAddActivityTag,
  onRemoveActivityTag,
  onClearActivityTags,
  onRetryActivityTags,
  onShareGpx,
  onProtectRouteEndpoint,
  isSavingPerceivedExertion,
  isLoadingActivityTags,
  isSavingActivityTags,
  isClearingHistory,
  activityTagStorageError,
  isSharingGpx,
  isSavingRoutePrivacyZone,
  activeRoutePrivacyZoneCount,
}: {
  workout: LocalWorkout;
  onHide: () => void;
  onSetPerceivedExertion: (rating: number | null) => void;
  activityTags: ActivityTagSet;
  activityTagDraft: string;
  onActivityTagDraftChange: (value: string) => void;
  onAddActivityTag: () => void;
  onRemoveActivityTag: (tag: ActivityTag) => void;
  onClearActivityTags: () => void;
  onRetryActivityTags: () => void;
  onShareGpx: (workout: LocalWorkout) => void;
  onProtectRouteEndpoint: (workout: LocalWorkout, endpoint: RoutePrivacyEndpoint) => void;
  isSavingPerceivedExertion: boolean;
  isLoadingActivityTags: boolean;
  isSavingActivityTags: boolean;
  isClearingHistory: boolean;
  activityTagStorageError: string | null;
  isSharingGpx: boolean;
  isSavingRoutePrivacyZone: boolean;
  activeRoutePrivacyZoneCount: number;
}) {
  const routePaceDetail = calculateLocalRoutePaceDetail(workout);
  const canProtectRouteStart = routePrivacyEndpointCoordinate(workout, "start") !== null;
  const canProtectRouteEnd = routePrivacyEndpointCoordinate(workout, "end") !== null;
  const visibleSplits = routePaceDetail.partialSplit
    ? [...routePaceDetail.splits, routePaceDetail.partialSplit]
    : routePaceDetail.splits;
  const ratingLabel = perceivedExertionLabel(workout.perceivedExertion);
  const isActivityTagEditorDisabled = isSavingActivityTags || isClearingHistory;

  return <View accessibilityLabel="Local workout detail" accessibilityLiveRegion="polite" style={styles.workoutDetail}>
    <View style={styles.workoutDetailHeading}>
      <View style={styles.workoutDetailHeadingCopy}>
        <Text style={styles.workoutDetailEyebrow}>SESSION DETAIL · ON DEVICE</Text>
        <Text style={styles.workoutDetailTitle}>{relativeDate(workout.startedAt)} {activityNoun(workout.activityType)}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Hide local workout detail" onPress={onHide} style={({ pressed }) => [styles.hideDetailButton, pressed && styles.pressed]}>
        <Text style={styles.hideDetailText}>Hide</Text>
      </Pressable>
    </View>

    <View style={styles.workoutDetailMetrics}>
      <View style={styles.workoutDetailMetric}><Text style={styles.workoutDetailMetricValue}>{formatDistance(workout.distanceMeters)}</Text><Text style={styles.workoutDetailMetricLabel}>distance</Text></View>
      <View style={styles.workoutDetailMetric}><Text style={styles.workoutDetailMetricValue}>{formatDuration(workout.movingSeconds)}</Text><Text style={styles.workoutDetailMetricLabel}>active time</Text></View>
      <View style={styles.workoutDetailMetric}><Text style={styles.workoutDetailMetricValue}>{formatPace(workout.distanceMeters, workout.movingSeconds)}</Text><Text style={styles.workoutDetailMetricLabel}>average pace</Text></View>
    </View>
    <Text style={styles.workoutDetailElapsed}>{formatDuration(workout.durationSeconds)} elapsed · {workout.pausedDurationSeconds > 0 ? `${formatDuration(workout.pausedDurationSeconds)} paused or interrupted` : "no recorded pause or interruption"} · {workout.samples.length} stored route points</Text>

    <View style={styles.exertionPanel}>
      <View style={styles.exertionHeading}>
        <View style={styles.exertionHeadingCopy}>
          <Text style={styles.exertionTitle}>SELF-REPORTED EXERTION</Text>
          <Text style={styles.exertionValue}>{workout.perceivedExertion === undefined ? "How did this session feel?" : `${workout.perceivedExertion}/10 · ${ratingLabel ?? "reported"}`}</Text>
        </View>
        {workout.perceivedExertion !== undefined && <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear self-reported exertion"
          accessibilityState={{ disabled: isSavingPerceivedExertion, busy: isSavingPerceivedExertion }}
          disabled={isSavingPerceivedExertion}
          onPress={() => onSetPerceivedExertion(null)}
          style={({ pressed }) => [styles.clearExertionButton, (pressed || isSavingPerceivedExertion) && styles.pressed]}
        ><Text style={styles.clearExertionText}>Clear</Text></Pressable>}
      </View>
      <Text style={styles.exertionCopy}>Optional 1–10 check-in stored only with this workout on this phone. It does not measure heart rate, recovery, readiness, or injury risk.</Text>
      <View style={styles.exertionOptions}>
        {PERCEIVED_EXERTION_OPTIONS.map((rating) => {
          const selected = workout.perceivedExertion === rating;
          return <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Set self-reported exertion to ${rating} out of 10, ${perceivedExertionLabel(rating)}`}
            accessibilityState={{ selected, disabled: isSavingPerceivedExertion, busy: isSavingPerceivedExertion }}
            disabled={isSavingPerceivedExertion}
            key={rating}
            onPress={() => onSetPerceivedExertion(rating)}
            style={({ pressed }) => [
              styles.exertionOption,
              selected && styles.exertionOptionSelected,
              (pressed || isSavingPerceivedExertion) && styles.pressed,
            ]}
          ><Text style={[styles.exertionOptionText, selected && styles.exertionOptionTextSelected]}>{rating}</Text></Pressable>;
        })}
      </View>
    </View>

    {workout.status === "completed" && <View style={styles.activityTagsPanel}>
      <View style={styles.activityTagsHeading}>
        <View style={styles.activityTagsHeadingCopy}>
          <Text style={styles.activityTagsTitle}>PERSONAL LABELS</Text>
          <Text style={styles.activityTagsValue}>{activityTags.length === 0 ? "No labels saved" : `${activityTags.length}/${MAX_ACTIVITY_TAGS_PER_ACTIVITY} saved on this phone`}</Text>
        </View>
        {activityTags.length > 0 && !isLoadingActivityTags && !activityTagStorageError && <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear all personal activity labels"
          accessibilityState={{ disabled: isActivityTagEditorDisabled, busy: isActivityTagEditorDisabled }}
          disabled={isActivityTagEditorDisabled}
          onPress={onClearActivityTags}
          style={({ pressed }) => [styles.clearActivityTagsButton, (pressed || isActivityTagEditorDisabled) && styles.pressed]}
        ><Text style={styles.clearActivityTagsText}>Clear</Text></Pressable>}
      </View>
      <Text style={styles.activityTagsCopy}>{ACTIVITY_TAGS_LIMITATION}</Text>
      {isLoadingActivityTags ? <View style={styles.activityTagsLoading}><ActivityIndicator color={COLORS.moss} /><Text style={styles.activityTagsLoadingText}>Opening labels…</Text></View> : activityTagStorageError ? <View style={styles.activityTagsError}>
        <Text style={styles.activityTagsErrorTitle}>Labels need attention</Text>
        <Text style={styles.activityTagsErrorCopy}>{activityTagStorageError}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Retry opening personal activity labels" accessibilityState={{ disabled: isActivityTagEditorDisabled, busy: isActivityTagEditorDisabled }} disabled={isActivityTagEditorDisabled} onPress={onRetryActivityTags} style={({ pressed }) => [styles.activityTagsRetryButton, (pressed || isActivityTagEditorDisabled) && styles.pressed]}><Text style={styles.activityTagsRetryText}>Try again</Text></Pressable>
      </View> : <>
        {activityTags.length === 0 ? <Text style={styles.activityTagsEmpty}>Add an optional private label such as “commute” or “after work.”</Text> : <View style={styles.activityTagList}>
          {activityTags.map((tag) => <Pressable
            key={tag}
            accessibilityRole="button"
            accessibilityLabel={`Remove personal label ${tag}`}
            accessibilityState={{ disabled: isActivityTagEditorDisabled, busy: isActivityTagEditorDisabled }}
            disabled={isActivityTagEditorDisabled}
            onPress={() => onRemoveActivityTag(tag)}
            style={({ pressed }) => [styles.activityTagChip, (pressed || isActivityTagEditorDisabled) && styles.pressed]}
          ><Text style={styles.activityTagChipText}>{tag} ×</Text></Pressable>)}
        </View>}
        <View style={styles.activityTagInputRow}>
          <TextInput
            accessibilityLabel="New personal activity label"
            accessibilityHint={`Private text label, up to ${MAX_ACTIVITY_TAG_LENGTH} characters`}
            editable={!isActivityTagEditorDisabled && activityTags.length < MAX_ACTIVITY_TAGS_PER_ACTIVITY}
            // React Native counts UTF-16 code units here. Permit the maximum
            // possible representation of 32 Unicode code points, then let
            // the canonical domain validation enforce its code-point limit.
            maxLength={MAX_ACTIVITY_TAG_LENGTH * 2}
            onChangeText={onActivityTagDraftChange}
            onSubmitEditing={onAddActivityTag}
            placeholder="Add a label"
            placeholderTextColor="#8CA29C"
            returnKeyType="done"
            style={styles.activityTagInput}
            value={activityTagDraft}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add personal activity label"
            accessibilityState={{ disabled: isActivityTagEditorDisabled || activityTags.length >= MAX_ACTIVITY_TAGS_PER_ACTIVITY, busy: isActivityTagEditorDisabled }}
            disabled={isActivityTagEditorDisabled || activityTags.length >= MAX_ACTIVITY_TAGS_PER_ACTIVITY}
            onPress={onAddActivityTag}
            style={({ pressed }) => [styles.activityTagAddButton, (pressed || isActivityTagEditorDisabled || activityTags.length >= MAX_ACTIVITY_TAGS_PER_ACTIVITY) && styles.pressed]}
          ><Text style={styles.activityTagAddText}>{isSavingActivityTags ? "Saving…" : "Add"}</Text></Pressable>
        </View>
      </>}
    </View>}

    <View style={styles.detailRouteRow}>
      <OfflineRoutePreview detail samples={workout.samples} />
      <View style={styles.detailRouteCopy}>
        <Text style={styles.detailRouteTitle}>LOCAL ROUTE SKETCH · NOT A MAP</Text>
        <Text style={styles.detailRouteText}>This is a shape drawn from route points stored on this phone. It has no map tiles, place data, or navigation.</Text>
      </View>
    </View>

    <WorkoutRouteMap samples={workout.samples} />

    <View style={styles.gpxExportPanel}>
      <View style={styles.gpxExportCopy}><Text style={styles.gpxExportTitle}>PORTABLE GPX</Text><Text style={styles.gpxExportText}>Create a one-time copy of recorded GPS coordinates for a compatible app or file destination. Saved privacy zones are applied before sharing. It never adds elevation, heart rate, or inferred metrics.</Text></View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Share recorded GPX route"
        accessibilityHint="Shows a confirmation because GPX can reveal route locations outside saved privacy zones"
        accessibilityState={{ disabled: isSharingGpx || isSavingRoutePrivacyZone, busy: isSharingGpx || isSavingRoutePrivacyZone }}
        disabled={isSharingGpx || isSavingRoutePrivacyZone}
        onPress={() => onShareGpx(workout)}
        style={({ pressed }) => [styles.gpxExportButton, (pressed || isSharingGpx || isSavingRoutePrivacyZone) && styles.pressed]}
      ><Text style={styles.gpxExportButtonText}>{isSharingGpx ? "Preparing…" : isSavingRoutePrivacyZone ? "Saving privacy…" : "Share GPX"}</Text></Pressable>
    </View>

    <View style={styles.routePrivacyPanel}>
      <View style={styles.routePrivacyCopy}><Text style={styles.routePrivacyTitle}>ROUTE PRIVACY</Text><Text style={styles.routePrivacyText}>{activeRoutePrivacyZoneCount === 0 ? "Save a local circle around this route’s recorded start or end before a future GPX share." : `${activeRoutePrivacyZoneCount} active local privacy ${activeRoutePrivacyZoneCount === 1 ? "zone removes" : "zones remove"} matching points before future GPX shares.`}</Text></View>
      <View style={styles.routePrivacyActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Protect the recorded route start with a privacy zone"
          accessibilityState={{ disabled: isSavingRoutePrivacyZone || !canProtectRouteStart, busy: isSavingRoutePrivacyZone }}
          disabled={isSavingRoutePrivacyZone || !canProtectRouteStart}
          onPress={() => onProtectRouteEndpoint(workout, "start")}
          style={({ pressed }) => [styles.routePrivacyButton, (pressed || isSavingRoutePrivacyZone || !canProtectRouteStart) && styles.pressed]}
        ><Text style={styles.routePrivacyButtonText}>Protect start</Text></Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Protect the recorded route end with a privacy zone"
          accessibilityState={{ disabled: isSavingRoutePrivacyZone || !canProtectRouteEnd, busy: isSavingRoutePrivacyZone }}
          disabled={isSavingRoutePrivacyZone || !canProtectRouteEnd}
          onPress={() => onProtectRouteEndpoint(workout, "end")}
          style={({ pressed }) => [styles.routePrivacyButton, (pressed || isSavingRoutePrivacyZone || !canProtectRouteEnd) && styles.pressed]}
        ><Text style={styles.routePrivacyButtonText}>Protect end</Text></Pressable>
      </View>
    </View>

    <View style={styles.splitPanel}>
      <View style={styles.splitPanelHeading}>
        <View><Text style={styles.splitPanelTitle}>GPS ROUTE SPLITS</Text><Text style={styles.splitPanelSource}>CONTINUOUS LOCAL TRACE</Text></View>
        <Text style={styles.splitPanelTag}>ON DEVICE</Text>
      </View>
      {routePaceDetail.status === "available" ? <>
        <Text style={styles.splitPanelCopy}>{routePaceDetail.routeDistanceMeters === null ? "Continuous local GPS trace" : `${formatDistance(routePaceDetail.routeDistanceMeters)} continuous GPS trace`}</Text>
        <View style={styles.splitList}>
          {visibleSplits.map((split) => <View key={`${split.splitNumber}-${split.isPartial ? "partial" : "full"}`} style={styles.splitRow}>
            <Text style={styles.splitName}>{split.isPartial ? `Partial ${formatDistance(split.distanceMeters)}` : `KM ${split.splitNumber}`}</Text>
            <Text style={styles.splitTime}>{formatDuration(Math.round(split.elapsedSeconds))}</Text>
            <Text style={styles.splitPace}>{formatPace(1_000, split.paceSecondsPerKilometre)}</Text>
          </View>)}
        </View>
        <Text style={styles.splitLimitation}>{routePaceDetail.limitation}</Text>
      </> : <>
        <Text style={styles.splitUnavailableTitle}>GPS splits unavailable for this session</Text>
        <Text style={styles.splitLimitation}>{routePaceDetail.limitation}</Text>
      </>}
    </View>
  </View>;
}

export default function App() {
  const [tab, setTab] = useState<AppTab>("today");
  const listRef = useRef<FlatList<LocalWorkoutSummary>>(null);
  const navigateTo = useCallback((nextTab: AppTab) => {
    setTab(nextTab);
    requestAnimationFrame(() => listRef.current?.scrollToOffset({ offset: 0, animated: false }));
  }, []);
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (tab === "today") return false;
      navigateTo("today");
      return true;
    });
    return () => back.remove();
  }, [navigateTo, tab]);
  const [activeWorkout, setActiveWorkout] = useState<LocalWorkout | null>(null);
  const [workouts, setWorkouts] = useState<LocalWorkoutSummary[]>([]);
  const [localGoalDefinitions, setLocalGoalDefinitions] = useState<LocalGoalDefinition[]>([]);
  const [goalProgressClock, setGoalProgressClock] = useState(() => Date.now());
  const [isAppVisible, setIsAppVisible] = useState(() => AppState.currentState === "active");
  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => setIsAppVisible(state === "active"));
    return () => listener.remove();
  }, []);
  const [isLoadingGoals, setIsLoadingGoals] = useState(true);
  const [isSavingGoal, setIsSavingGoal] = useState(false);
  const [goalStorageError, setGoalStorageError] = useState<string | null>(null);
  const [trainingCalendarEntries, setTrainingCalendarEntries] = useState<TrainingCalendarEntry[]>([]);
  const [calendarDraftActivity, setCalendarDraftActivity] = useState<WorkoutActivityType>("running");
  const [isLoadingCalendar, setIsLoadingCalendar] = useState(true);
  const [isSavingCalendar, setIsSavingCalendar] = useState(false);
  const [calendarStorageError, setCalendarStorageError] = useState<string | null>(null);
  const [structuredWorkoutTemplates, setStructuredWorkoutTemplates] = useState<StructuredWorkout[]>([]);
  const [structuredTemplateDraftActivity, setStructuredTemplateDraftActivity] = useState<WorkoutActivityType>("running");
  const [structuredTemplateDraftKind, setStructuredTemplateDraftKind] = useState<StructuredTemplateOutlineKind>("simple");
  const [isLoadingStructuredTemplates, setIsLoadingStructuredTemplates] = useState(true);
  const [isSavingStructuredTemplate, setIsSavingStructuredTemplate] = useState(false);
  const [structuredTemplateStorageError, setStructuredTemplateStorageError] = useState<string | null>(null);
  const [selectedPlayerOutline, setSelectedPlayerOutline] = useState<StructuredWorkout | null>(null);
  const [routePrivacyZones, setRoutePrivacyZones] = useState<CircularRoutePrivacyZone[]>([]);
  const [isLoadingRoutePrivacyZones, setIsLoadingRoutePrivacyZones] = useState(true);
  const [isSavingRoutePrivacyZone, setIsSavingRoutePrivacyZone] = useState(false);
  const [routePrivacyStorageError, setRoutePrivacyStorageError] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [movingSeconds, setMovingSeconds] = useState(0);
  const [selectedActivity, setSelectedActivity] = useState<WorkoutActivityType>("running");
  const [isReady, setIsReady] = useState(false);
  const [isClearingHistory, setIsClearingHistory] = useState(false);
  const [isFinishingWorkout, setIsFinishingWorkout] = useState(false);
  const [isStartingWorkout, setIsStartingWorkout] = useState(false);
  const [selectedWorkoutId, setSelectedWorkoutId] = useState<string | null>(null);
  const [selectedWorkout, setSelectedWorkout] = useState<LocalWorkout | null>(null);
  const [isLoadingWorkoutDetail, setIsLoadingWorkoutDetail] = useState(false);
  const [isSavingPerceivedExertion, setIsSavingPerceivedExertion] = useState(false);
  const [activityTags, setActivityTags] = useState<ActivityTagSet>([]);
  const [activityTagDraft, setActivityTagDraft] = useState("");
  const [isLoadingActivityTags, setIsLoadingActivityTags] = useState(false);
  const [isSavingActivityTags, setIsSavingActivityTags] = useState(false);
  const [activityTagStorageError, setActivityTagStorageError] = useState<string | null>(null);
  const [isSharingGpx, setIsSharingGpx] = useState(false);
  const [workoutDetailError, setWorkoutDetailError] = useState<string | null>(null);
  const [storageRecoveryError, setStorageRecoveryError] = useState<string | null>(null);
  const [syncMessage, setSyncMessageValue] = useState("Private by default. Your workouts and analytics stay on this phone.");
  const [showStatusMessage, setShowStatusMessage] = useState(false);
  const setSyncMessage = useCallback((message: string) => {
    setSyncMessageValue(message);
    setShowStatusMessage(true);
  }, []);
  const activeWorkoutRef = useRef<LocalWorkout | null>(null);
  const subscription = useRef<Location.LocationSubscription | null>(null);
  const workoutSaveChain = useRef<Promise<void>>(Promise.resolve());
  const locationWriteChain = useRef<Promise<void>>(Promise.resolve());
  const nativeDrainChain = useRef<Promise<void>>(Promise.resolve());
  const nativeStateChain = useRef<Promise<void>>(Promise.resolve());
  // Start/Resume must finish (or observe Finish's finalization fence) before
  // a later Pause/Finish command reads Android state. This prevents a native
  // foreground service from being created after its canonical workout closed.
  const nativeStartResumeChain = useRef<Promise<void>>(Promise.resolve());
  const finalizingWorkoutId = useRef<string | null>(null);
  const startingWorkoutInProgress = useRef(false);
  const selectedWorkoutIdRef = useRef<string | null>(null);
  const workoutDetailRequest = useRef(0);
  const perceivedExertionRequest = useRef(0);
  const activityTagRequest = useRef(0);
  const activityTagMutationInProgress = useRef(false);
  const clearHistoryInProgress = useRef(false);
  const calendarMutationInProgress = useRef(false);
  const calendarMutationChain = useRef<Promise<void>>(Promise.resolve());
  const structuredTemplateMutationInProgress = useRef(false);
  const routePrivacyMutationInProgress = useRef(false);
  const gpsOutlierCandidate = useRef<GpsOutlierCandidate | null>(null);
  const nativeEngineAvailable = isNativeWorkoutEngineAvailable();
  const localAnalytics = useMemo(() => calculateLocalAnalytics(workouts), [workouts]);
  const localGoalProgress = useMemo(
    () => evaluateLocalGoals(localGoalDefinitions, workouts, { now: goalProgressClock }),
    [goalProgressClock, localGoalDefinitions, workouts],
  );
  const standardGoalProgress = useMemo(
    () => localGoalProgress.filter((progress) => !isLocalPersonalChallenge(progress.definition)),
    [localGoalProgress],
  );
  const personalChallengeProgress = useMemo(
    () => localGoalProgress.filter((progress) => isLocalPersonalChallenge(progress.definition)),
    [localGoalProgress],
  );
  const calendarToday = useMemo(
    () => deviceCalendarDate(new Date(goalProgressClock)),
    [goalProgressClock],
  );
  const calendarAgenda = useMemo(
    () => Array.from({ length: 7 }, (_, index) => {
      const date = addTrainingCalendarDays(calendarToday, index);
      return getTrainingCalendarDay(trainingCalendarEntries, date);
    }),
    [calendarToday, trainingCalendarEntries],
  );
  // Rescheduled entries are deliberately hidden from their old day so they do
  // not look like a missed session. Keep their audit trail visible elsewhere
  // instead of silently burying the owner’s original plan.
  const calendarRescheduleAudit = useMemo(() => {
    const entriesById = new Map(trainingCalendarEntries.map((entry) => [entry.entryId, entry]));
    return trainingCalendarEntries
      .filter((entry) => entry.status === "rescheduled")
      .map((entry) => ({
        entry,
        replacement: entry.rescheduledToEntryId === undefined
          ? undefined
          : entriesById.get(entry.rescheduledToEntryId),
      }));
  }, [trainingCalendarEntries]);
  const calendarAdherence = useMemo(
    () => evaluateTrainingCalendarAdherence(trainingCalendarEntries, {
      through: calendarToday,
      workouts,
    }),
    [calendarToday, trainingCalendarEntries, workouts],
  );
  const locallyAvailableCompletedWorkoutIds = useMemo(
    () => new Set(workouts.filter((workout) => workout.status === "completed").map((workout) => workout.workoutId)),
    [workouts],
  );
  const activePrivacyZoneCount = useMemo(
    () => activeRoutePrivacyZoneCount(routePrivacyZones),
    [routePrivacyZones],
  );
  const featuredAnalyticsActivity = useMemo<WorkoutActivityType>(() =>
    workouts.find((workout) => workout.status === "completed")?.activityType ?? selectedActivity,
  [selectedActivity, workouts]);
  const featuredPersonalBests = localAnalytics.personalBests[featuredAnalyticsActivity];

  /**
   * Lifecycle commands can overlap on the JS event loop. Once Finish claims a
   * session, no delayed Pause/Resume/recovery/start continuation is allowed to
   * enqueue an older active-state write behind its completed record.
   */
  const isStillMutableSession = useCallback((workoutId: string): boolean => {
    const current = activeWorkoutRef.current;
    return finalizingWorkoutId.current === null &&
      current?.workoutId === workoutId && current.status !== "completed";
  }, []);

  const queueNativeStartOrResume = useCallback((operation: () => Promise<NativeWorkoutStatus | null>) => {
    const queued = nativeStartResumeChain.current.then(operation, operation);
    nativeStartResumeChain.current = queued.then(() => undefined, () => undefined);
    return queued;
  }, []);

  const closeSelectedWorkoutDetail = useCallback(() => {
    workoutDetailRequest.current += 1;
    perceivedExertionRequest.current += 1;
    activityTagRequest.current += 1;
    selectedWorkoutIdRef.current = null;
    setSelectedWorkoutId(null);
    setSelectedWorkout(null);
    setWorkoutDetailError(null);
    setIsLoadingWorkoutDetail(false);
    setIsSavingPerceivedExertion(false);
    setActivityTags([]);
    setActivityTagDraft("");
    setIsLoadingActivityTags(false);
    setActivityTagStorageError(null);
  }, []);

  const refreshWorkouts = useCallback(async () => {
    const summaries = await listWorkoutSummaries();
    setWorkouts(summaries);
    const selectedId = selectedWorkoutIdRef.current;
    if (selectedId && !summaries.some((workout) => workout.workoutId === selectedId)) {
      closeSelectedWorkoutDetail();
    }
  }, [closeSelectedWorkoutDetail]);

  const refreshLocalGoals = useCallback(async () => {
    setIsLoadingGoals(true);
    try {
      const definitions = await listLocalGoalDefinitions();
      setLocalGoalDefinitions(definitions);
      setGoalStorageError(null);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to read local goals safely.";
      setGoalStorageError(detail);
    } finally {
      setIsLoadingGoals(false);
    }
  }, []);

  const refreshTrainingCalendar = useCallback(async () => {
    setIsLoadingCalendar(true);
    try {
      const entries = await listTrainingCalendarEntries();
      setTrainingCalendarEntries(entries);
      setCalendarStorageError(null);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to read the local training calendar safely.";
      setCalendarStorageError(detail);
    } finally {
      setIsLoadingCalendar(false);
    }
  }, []);

  const refreshStructuredWorkoutTemplates = useCallback(async () => {
    setIsLoadingStructuredTemplates(true);
    try {
      const templates = await listStructuredWorkoutTemplates();
      setStructuredWorkoutTemplates(templates);
      setStructuredTemplateStorageError(null);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to read saved structured sessions safely.";
      setStructuredTemplateStorageError(detail);
    } finally {
      setIsLoadingStructuredTemplates(false);
    }
  }, []);

  const refreshRoutePrivacyZones = useCallback(async () => {
    setIsLoadingRoutePrivacyZones(true);
    try {
      const zones = await listCircularRoutePrivacyZones();
      setRoutePrivacyZones(zones);
      setRoutePrivacyStorageError(null);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to read route privacy zones safely.";
      // Do not substitute an empty array here. A failed zone read must never
      // make a future export look safe to perform without its saved policy.
      setRoutePrivacyStorageError(detail);
    } finally {
      setIsLoadingRoutePrivacyZones(false);
    }
  }, []);

  /**
   * UI-level fence shared with history removal. The data layer owns atomic
   * journal mutation; this chain makes a history purge wait for an already
   * accepted calendar action rather than deleting its workout mid-link.
   */
  const queueCalendarStorageOperation = useCallback(async <T,>(operation: () => Promise<T>): Promise<T> => {
    const queued = calendarMutationChain.current.then(operation, operation);
    calendarMutationChain.current = queued.then(() => undefined, () => undefined);
    return queued;
  }, []);

  const saveRoutePrivacyZone = useCallback(async (
    zone: CircularRoutePrivacyZone,
    successMessage: string,
  ): Promise<boolean> => {
    if (routePrivacyMutationInProgress.current) return false;
    routePrivacyMutationInProgress.current = true;
    setIsSavingRoutePrivacyZone(true);
    try {
      const savedZone = await saveCircularRoutePrivacyZone(zone);
      setRoutePrivacyZones((current) => {
        const existingIndex = current.findIndex((candidate) => candidate.id === savedZone.id);
        return existingIndex === -1
          ? [...current, savedZone]
          : current.map((candidate) => candidate.id === savedZone.id ? savedZone : candidate);
      });
      setRoutePrivacyStorageError(null);
      setSyncMessage(successMessage);
      return true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to save this route privacy zone safely.";
      Alert.alert("Route privacy was not updated", detail);
      return false;
    } finally {
      routePrivacyMutationInProgress.current = false;
      setIsSavingRoutePrivacyZone(false);
    }
  }, []);

  const createRoutePrivacyZoneAtEndpoint = useCallback(async (
    workout: LocalWorkout,
    endpoint: RoutePrivacyEndpoint,
    radiusMeters: number,
  ) => {
    const coordinate = routePrivacyEndpointCoordinate(workout, endpoint);
    if (!coordinate) {
      Alert.alert("Route point unavailable", `Neuron could not find a valid recorded route ${endpoint} to protect.`);
      return;
    }
    await saveRoutePrivacyZone(
      {
        id: `neuron-route-${workout.workoutId}-${endpoint}-${Crypto.randomUUID()}`,
        ...coordinate,
        radiusMeters,
        enabled: true,
      },
      `A ${radiusMeters} m local privacy zone now protects this route’s ${endpoint} before future GPX sharing. The recorded workout itself was not changed.`,
    );
  }, [saveRoutePrivacyZone]);

  const confirmCreateRoutePrivacyZone = useCallback((workout: LocalWorkout, endpoint: RoutePrivacyEndpoint) => {
    if (isSavingRoutePrivacyZone) return;
    const coordinate = routePrivacyEndpointCoordinate(workout, endpoint);
    if (!coordinate) {
      Alert.alert("Route point unavailable", `Neuron could not find a valid recorded route ${endpoint} to protect.`);
      return;
    }
    Alert.alert(
      `Protect this route ${endpoint}?`,
      "This saves a circle around the recorded GPS point on this phone. Future GPX exports remove points inside the circle plus a small GPS-error guard. It does not change this workout or hide it inside Neuron.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "200 m zone", onPress: () => void createRoutePrivacyZoneAtEndpoint(workout, endpoint, 200) },
        { text: "500 m zone", onPress: () => void createRoutePrivacyZoneAtEndpoint(workout, endpoint, 500) },
      ],
    );
  }, [createRoutePrivacyZoneAtEndpoint, isSavingRoutePrivacyZone]);

  const toggleRoutePrivacyZone = useCallback(async (zone: CircularRoutePrivacyZone) => {
    const enabling = zone.enabled === false;
    await saveRoutePrivacyZone(
      { ...zone, enabled: enabling },
      enabling
        ? "The local route privacy zone is active for future GPX shares."
        : "The local route privacy zone is paused. Future GPX shares can include this area unless another active zone covers it.",
    );
  }, [saveRoutePrivacyZone]);

  const removeRoutePrivacyZone = useCallback(async (zone: CircularRoutePrivacyZone) => {
    if (routePrivacyMutationInProgress.current) return;
    routePrivacyMutationInProgress.current = true;
    setIsSavingRoutePrivacyZone(true);
    try {
      const removed = await deleteCircularRoutePrivacyZone(zone.id);
      if (!removed) {
        Alert.alert("Privacy zone was not removed", "This local privacy zone is no longer available to remove.");
        return;
      }
      setRoutePrivacyZones((current) => current.filter((candidate) => candidate.id !== zone.id));
      setRoutePrivacyStorageError(null);
      setSyncMessage("The local route privacy zone was removed. Your recorded workout history was not changed.");
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to remove this route privacy zone safely.";
      Alert.alert("Privacy zone was not removed", detail);
    } finally {
      routePrivacyMutationInProgress.current = false;
      setIsSavingRoutePrivacyZone(false);
    }
  }, []);

  const confirmToggleRoutePrivacyZone = useCallback((zone: CircularRoutePrivacyZone) => {
    if (isSavingRoutePrivacyZone) return;
    if (zone.enabled === false) {
      void toggleRoutePrivacyZone(zone);
      return;
    }
    Alert.alert(
      "Pause this privacy zone?",
      "A paused zone will not remove its area from future GPX exports. The zone stays on this phone and can be enabled again later.",
      [
        { text: "Keep active", style: "cancel" },
        { text: "Pause zone", style: "destructive", onPress: () => void toggleRoutePrivacyZone(zone) },
      ],
    );
  }, [isSavingRoutePrivacyZone, toggleRoutePrivacyZone]);

  const confirmRemoveRoutePrivacyZone = useCallback((zone: CircularRoutePrivacyZone, index: number) => {
    if (isSavingRoutePrivacyZone) return;
    Alert.alert(
      `Remove privacy zone ${index + 1}?`,
      "This permanently removes this local route privacy rule. It does not remove or change any recorded workout.",
      [
        { text: "Keep zone", style: "cancel" },
        { text: "Remove", style: "destructive", onPress: () => void removeRoutePrivacyZone(zone) },
      ],
    );
  }, [isSavingRoutePrivacyZone, removeRoutePrivacyZone]);

  const applyCalendarMutation = useCallback(async (
    mutation: (entries: readonly TrainingCalendarEntry[]) => TrainingCalendarMutationResult,
    successMessage: string,
  ): Promise<boolean> => {
    if (calendarMutationInProgress.current) return false;
    calendarMutationInProgress.current = true;
    setIsSavingCalendar(true);
    try {
      const savedEntries = await queueCalendarStorageOperation(
        () => mutateTrainingCalendarEntries((currentEntries) => {
          const result = mutation(currentEntries);
          if (!result.ok) throw new Error(result.message);
          return result.entries;
        }),
      );
      setTrainingCalendarEntries(savedEntries);
      setCalendarStorageError(null);
      setSyncMessage(successMessage);
      return true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to save the local training calendar safely.";
      Alert.alert("Calendar was not updated", detail);
      return false;
    } finally {
      calendarMutationInProgress.current = false;
      setIsSavingCalendar(false);
    }
  }, [queueCalendarStorageOperation]);

  const addCalendarEntry = useCallback(async (scheduledFor: string) => {
    if (calendarMutationInProgress.current || clearHistoryInProgress.current) return;
    calendarMutationInProgress.current = true;
    setIsSavingCalendar(true);
    try {
      const entry = createTrainingCalendarEntry({
        entryId: Crypto.randomUUID(),
        title: calendarEntryTitle(calendarDraftActivity),
        activityType: calendarDraftActivity,
        scheduledFor,
        source: "local_authored",
      });
      const savedEntries = await queueCalendarStorageOperation(
        () => saveTrainingCalendarEntry(entry),
      );
      setTrainingCalendarEntries(savedEntries);
      setCalendarStorageError(null);
      setSyncMessage(`${entry.title} is planned for ${formatCalendarDate(scheduledFor)} on this phone.`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to add this local calendar entry safely.";
      Alert.alert("Session was not planned", detail);
    } finally {
      calendarMutationInProgress.current = false;
      setIsSavingCalendar(false);
    }
  }, [calendarDraftActivity, queueCalendarStorageOperation]);

  const saveStructuredTemplateOutline = useCallback(async (outlineKind: StructuredTemplateOutlineKind) => {
    if (structuredTemplateMutationInProgress.current) return;
    structuredTemplateMutationInProgress.current = true;
    setIsSavingStructuredTemplate(true);
    try {
      // One stable local record per activity/outline choice means tapping the
      // same choice refreshes it rather than quietly accumulating identical
      // templates the owner cannot distinguish or edit yet.
      const template = createLocalStructuredWorkoutOutline({
        id: `neuron-outline-${structuredTemplateDraftActivity}-${outlineKind}`,
        activityType: structuredTemplateDraftActivity,
        outlineKind,
      });
      const saved = await saveStructuredWorkoutTemplate(template);
      setStructuredWorkoutTemplates((current) => [
        saved,
        ...current.filter((candidate) => candidate.id !== saved.id),
      ]);
      setStructuredTemplateStorageError(null);
      setStructuredTemplateDraftKind(outlineKind);
      setSyncMessage(`${saved.title} is saved only on this phone. Its manual stages are an outline, not a coaching prescription.`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to save this local session outline safely.";
      Alert.alert("Saved session was not created", detail);
    } finally {
      structuredTemplateMutationInProgress.current = false;
      setIsSavingStructuredTemplate(false);
    }
  }, [structuredTemplateDraftActivity]);

  const scheduleStructuredTemplate = useCallback(async (
    template: StructuredWorkout,
    scheduledFor: string,
  ) => {
    if (clearHistoryInProgress.current || isClearingHistory || structuredTemplateMutationInProgress.current) return;
    const entryId = Crypto.randomUUID();
    await applyCalendarMutation(
      (entries) => {
        const entry = scheduleStructuredWorkout(entryId, scheduledFor, template);
        return {
          ok: true,
          entries: [...entries, entry],
          changedEntryIds: [entry.entryId],
        };
      },
      `${template.title} is scheduled for ${formatCalendarDate(scheduledFor)} on this phone. Its stages remain a plan; they never control GPS recording automatically.`,
    );
  }, [applyCalendarMutation, isClearingHistory]);

  const removeStructuredTemplate = useCallback(async (template: StructuredWorkout) => {
    if (structuredTemplateMutationInProgress.current) return;
    structuredTemplateMutationInProgress.current = true;
    setIsSavingStructuredTemplate(true);
    try {
      // A schedule accepted first is serialized through this same calendar
      // chain. Read the durable journal after it settles rather than trusting
      // a possibly stale React render before deciding a template is orphaned.
      await calendarMutationChain.current;
      const currentCalendarEntries = await listTrainingCalendarEntries();
      setTrainingCalendarEntries(currentCalendarEntries);
      if (isStructuredWorkoutReferenced(currentCalendarEntries, template.id)) {
        Alert.alert(
          "Template is still referenced",
          "This saved session is retained by local calendar history, so Neuron will keep it rather than leave that plan without its original stage layout.",
        );
        return;
      }
      const removed = await deleteStructuredWorkoutTemplate(template.id);
      if (!removed) {
        Alert.alert("Saved session was not removed", "This saved session is no longer available to remove.");
        return;
      }
      setStructuredWorkoutTemplates((current) => current.filter((candidate) => candidate.id !== template.id));
      setStructuredTemplateStorageError(null);
      setSyncMessage("The saved session was removed from this phone. Existing workout history was not changed.");
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to remove this saved session safely.";
      Alert.alert("Saved session was not removed", detail);
    } finally {
      structuredTemplateMutationInProgress.current = false;
      setIsSavingStructuredTemplate(false);
    }
  }, []);

  const confirmRemoveStructuredTemplate = useCallback((template: StructuredWorkout) => {
    if (isSavingStructuredTemplate) return;
    Alert.alert(
      "Remove saved session?",
      `If no local calendar entry references it, this permanently removes \"${template.title}\" from this phone. It does not remove any recorded workout or calendar plan.`,
      [
        { text: "Keep session", style: "cancel" },
        { text: "Remove", style: "destructive", onPress: () => void removeStructuredTemplate(template) },
      ],
    );
  }, [isSavingStructuredTemplate, removeStructuredTemplate]);

  const linkCalendarEntryToLatestWorkout = useCallback(async (entry: TrainingCalendarEntry) => {
    if (clearHistoryInProgress.current || isClearingHistory) return;
    const alreadyLinked = new Set(
      trainingCalendarEntries
        .filter((candidate) => candidate.status === "completed" && candidate.completedWorkoutId)
        .map((candidate) => candidate.completedWorkoutId!),
    );
    const workout = workouts.find((candidate) =>
      candidate.status === "completed" &&
      candidate.activityType === entry.activityType &&
      !alreadyLinked.has(candidate.workoutId),
    );
    if (!workout) {
      Alert.alert(
        "No local workout to link",
        `Finish a local ${activityNoun(entry.activityType)} first, then explicitly link it here. A calendar entry is never marked complete automatically.`,
      );
      return;
    }
    // The summary list can be stale while a privacy cleanup or another local
    // surface runs. Confirm the exact canonical record before an atomic
    // calendar transition rather than linking an identity that no longer is a
    // completed local workout.
    const currentWorkout = await getWorkoutById(workout.workoutId);
    if (!currentWorkout || currentWorkout.status !== "completed") {
      await refreshWorkouts().catch(() => undefined);
      Alert.alert("Workout is no longer available", "This completed local workout was removed before it could be linked to the calendar.");
      return;
    }
    if (clearHistoryInProgress.current || isClearingHistory) return;
    await applyCalendarMutation(
      (entries) => completeTrainingCalendarEntry(entries, {
        entryId: entry.entryId,
        completedWorkoutId: currentWorkout.workoutId,
        completedAt: currentWorkout.endedAt ?? currentWorkout.startedAt,
      }),
      `${entry.title} is explicitly linked to a completed local ${activityNoun(entry.activityType)}.`,
    );
  }, [applyCalendarMutation, isClearingHistory, refreshWorkouts, trainingCalendarEntries, workouts]);

  const moveCalendarEntryToTomorrow = useCallback(async (entry: TrainingCalendarEntry) => {
    if (clearHistoryInProgress.current || isClearingHistory) return;
    const request = {
      entryId: entry.entryId,
      replacementEntryId: Crypto.randomUUID(),
      // Resolve the owner-facing word "tomorrow" at press time, not on the
      // prior minute's UI tick, so midnight/timezone changes cannot store the
      // previous day under a later label.
      scheduledFor: addTrainingCalendarDays(deviceCalendarDate(), 1),
      rescheduledAt: new Date().toISOString(),
    };
    await applyCalendarMutation(
      (entries) => rescheduleTrainingCalendarEntry(entries, request),
      `${entry.title} was moved to tomorrow. Its original date remains in local history.`,
    );
  }, [applyCalendarMutation, isClearingHistory]);

  const skipCalendarEntry = useCallback(async (entry: TrainingCalendarEntry) => {
    if (clearHistoryInProgress.current || isClearingHistory) return;
    const request = {
      entryId: entry.entryId,
      skippedAt: new Date().toISOString(),
    };
    await applyCalendarMutation(
      (entries) => skipTrainingCalendarEntry(entries, request),
      `${entry.title} was marked skipped on this phone.`,
    );
  }, [applyCalendarMutation, isClearingHistory]);

  const confirmLinkCalendarEntry = useCallback((entry: TrainingCalendarEntry) => {
    if (isClearingHistory) return;
    const alreadyLinked = new Set(
      trainingCalendarEntries
        .filter((candidate) => candidate.status === "completed" && candidate.completedWorkoutId)
        .map((candidate) => candidate.completedWorkoutId!),
    );
    const workout = workouts.find((candidate) =>
      candidate.status === "completed" &&
      candidate.activityType === entry.activityType &&
      !alreadyLinked.has(candidate.workoutId),
    );
    if (!workout) {
      void linkCalendarEntryToLatestWorkout(entry);
      return;
    }
    Alert.alert(
      "Link a completed local workout?",
      `This explicitly marks \"${entry.title}\" complete using the saved ${ACTIVITY_LABELS[workout.activityType].toLowerCase()} from ${relativeDate(workout.startedAt)}. It does not alter the workout itself.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Link workout", onPress: () => void linkCalendarEntryToLatestWorkout(entry) },
      ],
    );
  }, [isClearingHistory, linkCalendarEntryToLatestWorkout, trainingCalendarEntries, workouts]);

  const confirmMoveCalendarEntry = useCallback((entry: TrainingCalendarEntry) => {
    if (isSavingCalendar || isClearingHistory) return;
    Alert.alert(
      "Move this planned session?",
      `Move \"${entry.title}\" to tomorrow? Neuron will preserve the original local date as rescheduled rather than making it look missed.`,
      [
        { text: "Keep date", style: "cancel" },
        { text: "Move to tomorrow", onPress: () => void moveCalendarEntryToTomorrow(entry) },
      ],
    );
  }, [isClearingHistory, isSavingCalendar, moveCalendarEntryToTomorrow]);

  const confirmSkipCalendarEntry = useCallback((entry: TrainingCalendarEntry) => {
    if (isSavingCalendar || isClearingHistory) return;
    Alert.alert(
      "Skip this planned session?",
      `Mark \"${entry.title}\" skipped? This is a local calendar choice and does not delete or change any recorded workout.`,
      [
        { text: "Keep session", style: "cancel" },
        { text: "Mark skipped", style: "destructive", onPress: () => void skipCalendarEntry(entry) },
      ],
    );
  }, [isClearingHistory, isSavingCalendar, skipCalendarEntry]);

  const saveWeeklyGoal = useCallback(async (preset: WeeklyGoalPreset) => {
    if (isSavingGoal || isClearingHistory || clearHistoryInProgress.current) return;
    setIsSavingGoal(true);
    try {
      const savedGoal = await saveLocalGoalDefinition(weeklyGoalFromPreset(preset));
      setLocalGoalDefinitions((current) => {
        const existingIndex = current.findIndex((goal) => goal.goalId === savedGoal.goalId);
        if (existingIndex === -1) return [...current, savedGoal];
        return current.map((goal) => goal.goalId === savedGoal.goalId ? savedGoal : goal);
      });
      setGoalStorageError(null);
      setGoalProgressClock(Date.now());
      setSyncMessage(`${savedGoal.title ?? "Your weekly goal"} is stored only on this phone.`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to save this local goal safely.";
      Alert.alert("Goal was not saved", detail);
    } finally {
      setIsSavingGoal(false);
    }
  }, [isClearingHistory, isSavingGoal]);

  const savePersonalChallenge = useCallback(async (preset: LocalPersonalChallengePreset) => {
    if (isSavingGoal || isClearingHistory || clearHistoryInProgress.current) return;
    setIsSavingGoal(true);
    try {
      // Resolve the 28-day local civil window at the deliberate owner action,
      // not from a possibly stale prior render around midnight.
      const savedChallenge = await saveLocalGoalDefinition(localPersonalChallengeFromPreset(preset));
      setLocalGoalDefinitions((current) => {
        const existingIndex = current.findIndex((goal) => goal.goalId === savedChallenge.goalId);
        if (existingIndex === -1) return [...current, savedChallenge];
        return current.map((goal) => goal.goalId === savedChallenge.goalId ? savedChallenge : goal);
      });
      setGoalStorageError(null);
      setGoalProgressClock(Date.now());
      setSyncMessage(`${savedChallenge.title ?? "Your personal challenge"} is a private 28-day objective on this phone.`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to save this personal challenge safely.";
      Alert.alert("Challenge was not saved", detail);
    } finally {
      setIsSavingGoal(false);
    }
  }, [isClearingHistory, isSavingGoal]);

  const removeLocalGoal = useCallback(async (goal: LocalGoalDefinition) => {
    if (isSavingGoal || isClearingHistory || clearHistoryInProgress.current) return;
    const isChallenge = isLocalPersonalChallenge(goal);
    const noun = isChallenge ? "challenge" : "goal";
    setIsSavingGoal(true);
    try {
      const removed = await deleteLocalGoalDefinition(goal.goalId);
      if (!removed) {
        Alert.alert(`${isChallenge ? "Challenge" : "Goal"} was not removed`, `This local ${noun} is no longer available to remove.`);
        return;
      }
      setLocalGoalDefinitions((current) => current.filter((entry) => entry.goalId !== goal.goalId));
      setGoalProgressClock(Date.now());
      setSyncMessage(`The local ${noun} was removed from this phone. Workout history was not changed.`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : `Unable to remove this local ${noun} safely.`;
      Alert.alert(`${isChallenge ? "Challenge" : "Goal"} was not removed`, detail);
    } finally {
      setIsSavingGoal(false);
    }
  }, [isClearingHistory, isSavingGoal]);

  const confirmRemoveLocalGoal = useCallback((goal: LocalGoalDefinition) => {
    if (isSavingGoal || isClearingHistory || clearHistoryInProgress.current) return;
    const isChallenge = isLocalPersonalChallenge(goal);
    const noun = isChallenge ? "challenge" : "goal";
    Alert.alert(
      `Remove local ${noun}?`,
      `This permanently removes \"${goal.title ?? localGoalMetricLabel(goal.metric)}\" from this phone. It does not remove any workout history.`,
      [
        { text: `Keep ${noun}`, style: "cancel" },
        { text: "Remove", style: "destructive", onPress: () => void removeLocalGoal(goal) },
      ],
    );
  }, [isClearingHistory, isSavingGoal, removeLocalGoal]);

  const loadActivityTags = useCallback(async (workoutId: string) => {
    const requestId = activityTagRequest.current + 1;
    activityTagRequest.current = requestId;
    setIsLoadingActivityTags(true);
    setActivityTagStorageError(null);
    setActivityTags([]);
    try {
      const storedTags = await listCompletedWorkoutTags(workoutId);
      if (activityTagRequest.current !== requestId || selectedWorkoutIdRef.current !== workoutId) return;
      if (storedTags === null) {
        setActivityTagStorageError("This completed local workout is no longer available for labels.");
        return;
      }
      setActivityTags(storedTags);
    } catch (error) {
      if (activityTagRequest.current !== requestId || selectedWorkoutIdRef.current !== workoutId) return;
      const detail = error instanceof Error ? error.message : "Unable to read personal labels safely.";
      setActivityTagStorageError(detail);
    } finally {
      if (activityTagRequest.current === requestId && selectedWorkoutIdRef.current === workoutId) {
        setIsLoadingActivityTags(false);
      }
    }
  }, []);

  const toggleWorkoutDetail = useCallback((workoutId: string) => {
    if (selectedWorkoutIdRef.current === workoutId) {
      closeSelectedWorkoutDetail();
      return;
    }

    const requestId = workoutDetailRequest.current + 1;
    workoutDetailRequest.current = requestId;
    selectedWorkoutIdRef.current = workoutId;
    setSelectedWorkoutId(workoutId);
    setSelectedWorkout(null);
    setWorkoutDetailError(null);
    setIsLoadingWorkoutDetail(true);
    activityTagRequest.current += 1;
    setActivityTags([]);
    setActivityTagDraft("");
    setIsLoadingActivityTags(false);
    setActivityTagStorageError(null);
    void getWorkoutById(workoutId).then((workout) => {
      if (workoutDetailRequest.current !== requestId || selectedWorkoutIdRef.current !== workoutId) return;
      if (!workout) {
        setWorkoutDetailError("This local workout is no longer available.");
        return;
      }
      setSelectedWorkout(workout);
      if (workout.status === "completed") {
        void loadActivityTags(workoutId);
      }
    }).catch((error: unknown) => {
      if (workoutDetailRequest.current !== requestId || selectedWorkoutIdRef.current !== workoutId) return;
      const detail = error instanceof Error ? error.message : "Unable to open this local workout safely.";
      setWorkoutDetailError(detail);
    }).finally(() => {
      if (workoutDetailRequest.current === requestId && selectedWorkoutIdRef.current === workoutId) {
        setIsLoadingWorkoutDetail(false);
      }
    });
  }, [closeSelectedWorkoutDetail, loadActivityTags]);

  const savePerceivedExertion = useCallback(async (workoutId: string, rating: number | null) => {
    if (clearHistoryInProgress.current || isClearingHistory) return;
    const detailAtRequest = selectedWorkout;
    if (!detailAtRequest || detailAtRequest.workoutId !== workoutId || detailAtRequest.status !== "completed") return;

    const requestId = perceivedExertionRequest.current + 1;
    perceivedExertionRequest.current = requestId;
    setIsSavingPerceivedExertion(true);
    try {
      const saved = await setCompletedWorkoutPerceivedExertion(workoutId, rating);
      if (!saved) {
        if (perceivedExertionRequest.current === requestId && selectedWorkoutIdRef.current === workoutId) {
          setWorkoutDetailError("This local workout is no longer available to update.");
        }
        return;
      }
      if (perceivedExertionRequest.current !== requestId) return;

      setSelectedWorkout((current) => current?.workoutId === workoutId
        ? { ...current, perceivedExertion: rating ?? undefined }
        : current);
      setWorkouts((current) => current.map((workout) => workout.workoutId === workoutId
        ? { ...workout, perceivedExertion: rating ?? undefined }
        : workout));
      setSyncMessage(rating === null
        ? "The self-reported exertion was removed from this phone. GPS/effort load was unchanged."
        : `Your ${rating}/10 self-reported exertion is stored only on this phone. GPS/effort load was unchanged.`);
    } catch (error) {
      if (perceivedExertionRequest.current !== requestId) return;
      const detail = error instanceof Error ? error.message : "Unable to save the self-reported exertion safely.";
      Alert.alert("Exertion was not saved", detail);
    } finally {
      if (perceivedExertionRequest.current === requestId) {
        setIsSavingPerceivedExertion(false);
      }
    }
  }, [isClearingHistory, selectedWorkout]);

  const persistActivityTags = useCallback(async (nextTags: ActivityTagSet) => {
    if (clearHistoryInProgress.current || isClearingHistory || activityTagMutationInProgress.current) return;
    const detailAtRequest = selectedWorkout;
    if (!detailAtRequest || detailAtRequest.status !== "completed") return;
    const workoutId = detailAtRequest.workoutId;
    if (selectedWorkoutIdRef.current !== workoutId) return;

    const requestId = activityTagRequest.current + 1;
    activityTagRequest.current = requestId;
    activityTagMutationInProgress.current = true;
    setIsLoadingActivityTags(false);
    setIsSavingActivityTags(true);
    setActivityTagStorageError(null);
    try {
      const saved = await replaceCompletedWorkoutTags(workoutId, nextTags);
      if (activityTagRequest.current !== requestId || selectedWorkoutIdRef.current !== workoutId) return;
      if (saved === null) {
        setActivityTagStorageError("This completed local workout is no longer available for labels.");
        return;
      }
      setActivityTags(saved);
      setActivityTagDraft("");
      setSyncMessage(saved.length === 0
        ? "Personal labels were removed from this completed workout on this phone. GPS and analytics were unchanged."
        : `${saved.length} personal ${saved.length === 1 ? "label is" : "labels are"} stored only with this completed workout. GPS and analytics were unchanged.`);
    } catch (error) {
      if (activityTagRequest.current !== requestId || selectedWorkoutIdRef.current !== workoutId) return;
      const detail = error instanceof Error ? error.message : "Unable to save personal labels safely.";
      Alert.alert("Labels were not saved", detail);
    } finally {
      activityTagMutationInProgress.current = false;
      setIsSavingActivityTags(false);
    }
  }, [isClearingHistory, selectedWorkout]);

  const addActivityTagToSelectedWorkout = useCallback(() => {
    if (isLoadingActivityTags || isSavingActivityTags || activityTagMutationInProgress.current) return;
    try {
      const nextTags = addActivityTag(activityTags, activityTagDraft);
      if (nextTags === activityTags) {
        setActivityTagDraft("");
        return;
      }
      void persistActivityTags(nextTags);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Enter a valid personal label before saving.";
      Alert.alert("Label was not added", detail);
    }
  }, [activityTagDraft, activityTags, isLoadingActivityTags, isSavingActivityTags, persistActivityTags]);

  const removeActivityTagFromSelectedWorkout = useCallback((tag: ActivityTag) => {
    if (isSavingActivityTags || activityTagMutationInProgress.current) return;
    try {
      void persistActivityTags(removeActivityTag(activityTags, tag));
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to remove this personal label safely.";
      Alert.alert("Label was not removed", detail);
    }
  }, [activityTags, isSavingActivityTags, persistActivityTags]);

  const confirmClearActivityTags = useCallback(() => {
    if (activityTags.length === 0 || isSavingActivityTags || activityTagMutationInProgress.current) return;
    Alert.alert(
      "Clear personal labels?",
      "This removes only the optional private labels from this completed workout. It does not change its GPS, timing, analytics, or calendar links.",
      [
        { text: "Keep labels", style: "cancel" },
        { text: "Clear labels", style: "destructive", onPress: () => void persistActivityTags([]) },
      ],
    );
  }, [activityTags.length, isSavingActivityTags, persistActivityTags]);

  const retryActivityTags = useCallback(() => {
    const detailAtRequest = selectedWorkout;
    if (!detailAtRequest || detailAtRequest.status !== "completed") return;
    void loadActivityTags(detailAtRequest.workoutId);
  }, [loadActivityTags, selectedWorkout]);

  const shareGpx = useCallback(async (workout: LocalWorkout) => {
    if (isSharingGpx) return;
    // Never read/export a route while a user-requested privacy-rule write is
    // still in flight. The UI disables the button too; this guard protects an
    // already-open confirmation or an imperative future caller.
    if (routePrivacyMutationInProgress.current) {
      Alert.alert("Privacy change still saving", "Wait for the local privacy zone update to finish before preparing a GPX file.");
      return;
    }
    setIsSharingGpx(true);
    try {
      // Read at the share boundary rather than trusting a potentially stale
      // rendered list. If local zone storage cannot be read, this fails closed
      // before any raw GPX content or temporary file is prepared.
      const privacyZones = await listCircularRoutePrivacyZones();
      setRoutePrivacyZones(privacyZones);
      setRoutePrivacyStorageError(null);
      const result = await shareLocalGpxExport(workout, privacyZones);
      if (result.status === "unavailable") {
        Alert.alert("GPX is not available", result.message);
        return;
      }
      const activeZoneCount = activeRoutePrivacyZoneCount(privacyZones);
      setSyncMessage(
        `The GPX share sheet was opened for ${result.exportedPointCount} recorded GPS point${result.exportedPointCount === 1 ? "" : "s"}${activeZoneCount ? ` after applying ${activeZoneCount} active local privacy ${activeZoneCount === 1 ? "zone" : "zones"}` : " with no active local privacy zones"}. Neuron removed its temporary cache copy when the sheet closed; a destination you chose may retain its own copy.`,
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to prepare this local GPX export safely.";
      Alert.alert("GPX was not shared", detail);
    } finally {
      setIsSharingGpx(false);
    }
  }, [isSharingGpx]);

  const confirmShareGpx = useCallback((workout: LocalWorkout) => {
    if (isSharingGpx) return;
    Alert.alert(
      "Share recorded route?",
      "A GPX file can reveal valid recorded GPS points outside active local privacy zones, including a route start or end when no saved zone covers it. Neuron re-reads and applies local privacy zones before preparing the file, then removes its temporary cache copy after the share sheet closes. A destination you choose may keep its own copy.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Prepare & share", onPress: () => void shareGpx(workout) },
      ],
    );
  }, [isSharingGpx, shareGpx]);

  // Lifecycle and route writes all pass through one sequence. The live timer
  // is intentionally not persisted: elapsed time is reconstructed from the
  // durable start/pause anchors, so it cannot overwrite newer route samples.
  const persistWorkout = useCallback(async (workout: LocalWorkout) => {
    const save = workoutSaveChain.current.then(
      () => saveWorkout(workout),
      () => saveWorkout(workout),
    );
    workoutSaveChain.current = save.catch(() => undefined);
    await save;
  }, []);

  const persistActiveWorkout = useCallback(async (nextWorkout: LocalWorkout) => {
    await persistWorkout(nextWorkout);
    // The in-memory sequence high-water mark advances only after canonical
    // SQLite confirms the route point or state change is durable.
    activeWorkoutRef.current = nextWorkout;
    setActiveWorkout(nextWorkout);
  }, [persistWorkout]);

  const appendRecordedLocation = useCallback(async (
    location: RecordedLocation,
  ): Promise<LocationAppendOutcome> => {
    let outcome: LocationAppendOutcome = "deferred";
    const write = async () => {
      const current = activeWorkoutRef.current;
      if (!current) return;
      // An Expo watch callback can be queued after its subscription stops and
      // after another workout begins. Validate ownership inside this serialized
      // write, not only in the callback closure.
      if (!locationBelongsToWorkout(current.workoutId, location.sessionId)) return;
      let acceptsNativePausedPoint = false;
      if (location.nativeSequence !== undefined) {
        if (current.trackingMode !== "native") return;
        const pausedAtMs = current.pausedAt
          ? finiteTimestamp(new Date(current.pausedAt).getTime())
          : null;
        const decision = decideNativeDrainPoint(
          {
            status: current.status,
            nativeLastSequence: current.nativeLastSequence,
            pausedAtMs,
          },
          {
            sequence: location.nativeSequence,
            timestampMs: boundedWorkoutTimeMs(current, location.timestampMs),
          },
        );
        if (decision === "already_consumed") {
          outcome = "consumed";
          return;
        }
        if (decision === "defer") return;
        acceptsNativePausedPoint = current.status === "paused";
      }
      // A paused native service cannot create any new point after its locked
      // pause checkpoint. The decision above permits only a final buffered
      // pre-pause row, while a post-resume row stays in native SQLite and
      // blocks later sequences until its state transition is reconciled.
      if (current.status !== "recording" && !acceptsNativePausedPoint) return;
      if (location.nativeSequence !== undefined &&
        location.nativeSequence <= current.nativeLastSequence) {
        outcome = "consumed";
        return;
      }

      const advanceNativeSequence = async () => {
        if (location.nativeSequence !== undefined) {
          await persistActiveWorkout({ ...current, nativeLastSequence: location.nativeSequence });
        }
      };

      if (location.accuracyMeters !== undefined && location.accuracyMeters > MAX_ACCEPTED_ACCURACY_METERS) {
        await advanceNativeSequence();
        outcome = "consumed";
        return;
      }

      const timing = timingAt(current, location.timestampMs);
      const sample: CoordinateSample = {
        elapsedSeconds: timing.durationSeconds,
        latitude: location.latitude,
        longitude: location.longitude,
        accuracyMeters: location.accuracyMeters,
      };
      const previous = current.samples.at(-1);
      if (previous && sample.elapsedSeconds <= previous.elapsedSeconds) {
        await advanceNativeSequence();
        outcome = "consumed";
        return;
      }

      const additionalDistance = previous ? distanceBetween(previous, sample) : 0;
      if (previous) {
        const secondsSincePreviousSample = Math.max(1, sample.elapsedSeconds - previous.elapsedSeconds);
        const maximumSpeed = current.activityType === "cycling" ? 45 : current.activityType === "walking" ? 8 : 15;
        const accuracyAllowance = (previous.accuracyMeters ?? 0) + (sample.accuracyMeters ?? 0);
        if (additionalDistance > maximumSpeed * secondsSincePreviousSample + accuracyAllowance) {
          const candidate = gpsOutlierCandidate.current;
          const candidateDistance = candidate ? distanceBetween(candidate, sample) : Number.POSITIVE_INFINITY;
          const canReacquire = candidate !== null &&
            candidateDistance <= Math.max(GPS_REACQUISITION_CLUSTER_METERS, accuracyAllowance * 2) &&
            sample.elapsedSeconds > candidate.elapsedSeconds;

          if (canReacquire) {
            // Two nearby, accurate points establish a new GPS position after
            // an outlier. Continue the workout without adding the impossible
            // jump to distance or route geometry.
            gpsOutlierCandidate.current = null;
            await persistActiveWorkout({
              ...current,
              ...timing,
              nativeLastSequence: location.nativeSequence ?? current.nativeLastSequence,
              samples: [...current.samples, { ...sample, isGpsReacquisition: true }],
            });
            outcome = "consumed";
            return;
          }
          gpsOutlierCandidate.current = sample;
          await advanceNativeSequence();
          outcome = "consumed";
          return;
        }
      }

      gpsOutlierCandidate.current = null;
      await persistActiveWorkout({
        ...current,
        ...timing,
        nativeLastSequence: location.nativeSequence ?? current.nativeLastSequence,
        distanceMeters: current.distanceMeters + additionalDistance,
        samples: [...current.samples, sample],
      });
      outcome = "consumed";
    };

    // Expo fallback callbacks and native-buffer drains share one ordered write
    // chain. A final GPS callback cannot overwrite a completed workout.
    const queuedWrite = locationWriteChain.current.then(write, write);
    locationWriteChain.current = queuedWrite.catch(() => undefined);
    await queuedWrite;
    return outcome;
  }, [persistActiveWorkout]);

  const appendLocation = useCallback(async (location: Location.LocationObject, sessionId: string) => {
    await appendRecordedLocation({
      sessionId,
      timestampMs: location.timestamp,
      latitude: location.coords.latitude,
      longitude: location.coords.longitude,
      accuracyMeters: location.coords.accuracy ?? undefined,
    });
  }, [appendRecordedLocation]);

  const appendNativeLocation = useCallback(async (
    location: NativeWorkoutLocation,
  ): Promise<LocationAppendOutcome> => {
    const current = activeWorkoutRef.current;
    if (!current || current.workoutId !== location.sessionId || current.trackingMode !== "native") {
      return "deferred";
    }
    return appendRecordedLocation({
      sessionId: location.sessionId,
      timestampMs: location.timestampMs,
      latitude: location.latitude,
      longitude: location.longitude,
      accuracyMeters: location.accuracyMeters ?? undefined,
      nativeSequence: location.sequence,
    });
  }, [appendRecordedLocation]);

  const drainNativeLocations = useCallback(async (sessionId: string) => {
    // Live events and the periodic safety poll can arrive in either order. A
    // single drain queue always reads from the canonical high-water mark, so a
    // newer event can never make older buffered points look already consumed.
    const drain = async () => {
      let afterSequence = activeWorkoutRef.current?.workoutId === sessionId
        ? activeWorkoutRef.current.nativeLastSequence
        : -1;
      while (true) {
        const locations = await readNativeWorkoutLocations(sessionId, afterSequence);
        if (!locations.length) return;
        for (const location of locations) {
          const outcome = await appendNativeLocation(location);
          // Do not process a later row after an old paused canonical state
          // deferred this one. Advancing the high-water sequence past it would
          // make that retained native point permanently unreachable.
          if (outcome === "deferred") return;
        }
        const lastSequence = locations.at(-1)?.sequence;
        if (lastSequence === undefined || locations.length < 2_000) return;
        afterSequence = lastSequence;
      }
    };
    const queuedDrain = nativeDrainChain.current.then(drain, drain);
    nativeDrainChain.current = queuedDrain.catch(() => undefined);
    await queuedDrain;
  }, [appendNativeLocation]);

  const waitForNativeStop = useCallback(async (sessionId: string) => {
    const deadline = Date.now() + NATIVE_STOP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const status = await getNativeWorkoutStatus();
      if (!status) throw new Error("Native workout recorder is unavailable in this build.");
      if (status.sessionId !== sessionId || status.phase === "idle") return;
      await new Promise<void>((resolve) => setTimeout(resolve, NATIVE_STOP_POLL_INTERVAL_MS));
    }
    throw new Error("Android did not confirm that GPS recording stopped. Try Finish again; your local workout is still preserved.");
  }, []);

  const waitForNativePhase = useCallback(async (
    sessionId: string,
    expectedPhase: "paused" | "recording",
  ): Promise<NativeWorkoutStatus> => {
    const deadline = Date.now() + NATIVE_STOP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const status = await getNativeWorkoutStatus();
      if (!status || status.sessionId !== sessionId) {
        throw new Error("Android no longer has this active workout. Reopen Neuron to recover or finish its local record.");
      }
      if (status.phase === expectedPhase &&
        (expectedPhase !== "recording" || status.serviceRunning === true)) return status;
      if (status.phase === "recovery_required") {
        throw new Error(status.lastError ?? "Android needs recovery before this workout can continue.");
      }
      await new Promise<void>((resolve) => setTimeout(resolve, NATIVE_STOP_POLL_INTERVAL_MS));
    }
    throw new Error(`Android did not confirm the workout was ${expectedPhase}. Your local record is preserved.`);
  }, []);

  const stopLocationWatch = useCallback(() => {
    subscription.current?.remove();
    subscription.current = null;
  }, []);

  const ensureRecordingPermissions = useCallback(async (requestPermission: boolean, needsNotification: boolean): Promise<boolean> => {
    let permission = await Location.getForegroundPermissionsAsync();
    if (permission.status !== "granted" && requestPermission) {
      permission = await Location.requestForegroundPermissionsAsync();
    }
    if (permission.status !== "granted") return false;

    if (needsNotification && Platform.OS === "android" && Number(Platform.Version) >= 33) {
      let notificationGranted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
      if (!notificationGranted && requestPermission) {
        notificationGranted = (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) ===
          PermissionsAndroid.RESULTS.GRANTED;
      }
      if (!notificationGranted) {
        setSyncMessage("Allow notifications so Android can show the required active-workout indicator.");
        return false;
      }
    }
    return true;
  }, []);

  const startExpoLocationWatch = useCallback(async (requestPermission: boolean, sessionId: string): Promise<boolean> => {
    if (!isStillMutableSession(sessionId)) return false;
    if (subscription.current) return true;

    if (!await ensureRecordingPermissions(requestPermission, false)) return false;
    if (!isStillMutableSession(sessionId)) return false;

    let createdSubscription: Location.LocationSubscription | null = null;
    try {
      createdSubscription = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, distanceInterval: 5, timeInterval: 3000 },
        (location) => void appendLocation(location, sessionId),
      );
      if (!isStillMutableSession(sessionId)) {
        createdSubscription.remove();
        return false;
      }
      subscription.current = createdSubscription;
      const lastKnownPosition = await Location.getLastKnownPositionAsync();
      if (!isStillMutableSession(sessionId)) {
        if (subscription.current === createdSubscription) subscription.current = null;
        createdSubscription.remove();
        return false;
      }
      if (lastKnownPosition) await appendLocation(lastKnownPosition, sessionId);
      return isStillMutableSession(sessionId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Location tracking could not start";
      setSyncMessage(`Recording is saved locally. ${detail}`);
      // A stale start may fail after a newer session owns the shared fallback
      // watcher. Clean up only the watcher created by this call; broad cleanup
      // here could silently stop that newer recording.
      if (createdSubscription) {
        if (subscription.current === createdSubscription) subscription.current = null;
        createdSubscription.remove();
      }
      return false;
    }
  }, [appendLocation, ensureRecordingPermissions, isStillMutableSession]);

  const reconcileNativeWorkoutState = useCallback(async (status: NativeWorkoutStatus) => {
    const reconcile = async () => {
      const current = activeWorkoutRef.current;
      if (!current || current.trackingMode !== "native" || finalizingWorkoutId.current === current.workoutId) return;

      // A terminal handoff is session-scoped and durable. Do not infer that an
      // arbitrary idle native module ended this workout: doing so would force
      // a later JS clock into the activity interval.
      const nativeStopped = status.stoppedSessionId === current.workoutId;
      if (nativeStopped) {
        const stopped = activeWorkoutRef.current;
        if (!stopped || stopped.workoutId !== current.workoutId || stopped.status === "completed") return;
        const stoppedAtMs = nativePausedOrStoppedBoundaryMs(stopped, status);
        // Normalize an old paused anchor before draining terminal rows. A
        // user may have resumed and stopped Android while JS was absent; the
        // old anchor then spans active time and must never reach timingAt.
        const timing = timingWithNativeClosedPauseLedger(stopped, status, stoppedAtMs, true);
        await persistActiveWorkout({
          ...stopped,
          ...timing,
          status: "paused",
          pausedAt: isoAtMs(stoppedAtMs),
          nativeOpenPauseStartedAtMs: undefined,
          nativeLastTransitionAtMs: Math.max(
            finiteTimestamp(stopped.nativeLastTransitionAtMs) ?? stoppedAtMs,
            stoppedAtMs,
          ),
          lastSyncError: "Android is no longer recording. Choose Finish to save the local workout.",
        });
        if (!isStillMutableSession(current.workoutId)) return;
        // `pausedAt` now equals the terminal boundary, so only pre-terminal
        // durable points can be copied. This is safe even if the prior JS
        // checkpoint was an old open pause.
        await drainNativeLocations(current.workoutId);
        setSyncMessage("Recording stopped outside Neuron. Review the local workout, then choose Finish.");
        return;
      }

      if (status.sessionId !== current.workoutId) return;

      // State/notification events can arrive behind a newer status poll. Do
      // not let an old PAUSED snapshot reopen a later RECORDING checkpoint,
      // or an old RECORDING snapshot override a newer native pause.
      if (isStaleNativeActiveStatus(current, status)) return;

      // An accepted native command is not proof that Android admitted the
      // foreground recorder. Until native reports a live service, do not let
      // this JS process keep canonical recording time advancing via Date.now.
      // The native Store owns the bounded start grace and will eventually
      // publish recovery if acknowledgement never arrives; this local pause
      // merely uses its already durable start/last-route boundary meanwhile.
      if (status.phase === "recording" && status.serviceRunning === false) {
        if (!isStillMutableSession(current.workoutId)) return;
        const boundaryMs = nativePauseBoundaryMs(current, status);
        const timing = timingWithNativeClosedPauseLedger(current, status, boundaryMs, false);
        const awaitingAcknowledgement = finiteTimestamp(status.awaitingServiceStartAtMs) !== null;
        const alreadySafelyPaused = current.status === "paused" &&
          finiteTimestamp(current.nativeOpenPauseStartedAtMs) === boundaryMs;
        if (!alreadySafelyPaused) {
          await persistActiveWorkout({
            ...current,
            ...timing,
            status: "paused",
            pausedAt: isoAtMs(boundaryMs),
            nativeOpenPauseStartedAtMs: boundaryMs,
            nativeLastTransitionAtMs: nativeTransitionWatermarkMs(current, status),
            lastSyncError: awaitingAcknowledgement
              ? "Android is confirming the active-workout service."
              : "Android recorder is not running; choose Resume or Finish.",
          });
        }
        setSyncMessage(awaitingAcknowledgement
          ? "Android is confirming the active-workout service."
          : "Android recorder stopped safely. Resume or finish the recovered workout.");
        return;
      }

      if (status.phase === "recording") {
        if (current.status === "recording") {
          const timing = timingWithNativeClosedPauseLedger(current, status, Date.now(), false);
          const nativeLastTransitionAtMs = nativeTransitionWatermarkMs(current, status);
          if (
            timing.nativePausedMsApplied !== current.nativePausedMsApplied ||
            nativeLastTransitionAtMs !== current.nativeLastTransitionAtMs
          ) {
            await persistActiveWorkout({
              ...current,
              ...timing,
              nativeOpenPauseStartedAtMs: undefined,
              nativeLastTransitionAtMs,
            });
          }
          return;
        }
        if (!isStillMutableSession(current.workoutId)) return;
        const resumedAtMs = nativeResumeBoundaryMs(current, status);
        // A native recorder with no valid native transition timestamp is not
        // enough evidence to turn a recovered pause into active JS time.
        if (resumedAtMs === null) return;
        const hasNativeLedger = nativeClosedPauseMilliseconds(status, false) !== null;
        const hasLocalOnlyPause = current.nativeOpenPauseStartedAtMs === undefined;
        const timing = hasNativeLedger && !hasLocalOnlyPause
          ? timingWithNativeClosedPauseLedger(current, status, resumedAtMs, false)
          : timingAt(current, resumedAtMs);
        await persistActiveWorkout({
          ...current,
          ...timing,
          status: "recording",
          pausedAt: undefined,
          pausedDurationSeconds: timing.pausedDurationSeconds,
          nativePausedMsApplied: nativePauseWatermarkAfterStatus(current, status, false),
          nativeOpenPauseStartedAtMs: undefined,
          nativeLastTransitionAtMs: nativeTransitionWatermarkMs(current, status),
        });
        if (!isStillMutableSession(current.workoutId)) return;
        await drainNativeLocations(current.workoutId);
        setSyncMessage("GPS recording resumed from Android's active-workout controls.");
        return;
      }

      if (status.phase === "paused" || status.phase === "recovery_required") {
        if (!isStillMutableSession(current.workoutId)) return;
        const recovered = activeWorkoutRef.current;
        if (!recovered || recovered.workoutId !== current.workoutId || recovered.status === "completed") return;
        if (isStaleNativeActiveStatus(recovered, status)) return;
        const pausedAtMs = nativePauseBoundaryMs(recovered, status);
        const timing = timingWithNativeClosedPauseLedger(recovered, status, pausedAtMs, false);
        await persistActiveWorkout({
          ...recovered,
          ...timing,
          status: "paused",
          pausedAt: isoAtMs(pausedAtMs),
          nativeOpenPauseStartedAtMs: pausedAtMs,
          nativeLastTransitionAtMs: nativeTransitionWatermarkMs(recovered, status),
          lastSyncError: status.phase === "recovery_required"
            ? status.lastError ?? "Android stopped the recorder; choose Resume or Finish."
            : recovered.lastSyncError,
        });
        if (!isStillMutableSession(current.workoutId)) return;
        // Reconcile the pause boundary before draining. A buffered point after
        // a missed native resume must use this newer boundary, not a stale JS
        // pausedAt from an earlier notification action.
        await drainNativeLocations(current.workoutId);
        setSyncMessage(status.phase === "recovery_required"
          ? "Android stopped the recorder safely. Resume or finish the recovered workout."
          : "Workout was paused from Android's active-workout controls.");
      }
    };
    const queuedReconcile = nativeStateChain.current.then(reconcile, reconcile);
    nativeStateChain.current = queuedReconcile.catch(() => undefined);
    await queuedReconcile;
  }, [drainNativeLocations, isStillMutableSession, persistActiveWorkout]);

  const startNativeTracking = useCallback(async (sessionId: string, plan?: PhoneWorkoutPlan): Promise<boolean> => {
    if (!isStillMutableSession(sessionId)) return false;
    if (!await ensureRecordingPermissions(true, true)) return false;
    if (!isStillMutableSession(sessionId)) return false;
    let status: NativeWorkoutStatus | null = null;
    try {
      status = await queueNativeStartOrResume(async () => {
        if (!isStillMutableSession(sessionId)) return null;
        return startNativeWorkout(sessionId, plan);
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Android's native recorder could not start";
      setSyncMessage(`Workout remains saved locally. ${detail}`);
      return false;
    }
    if (!status || status.accepted === false || !isStillMutableSession(sessionId)) return false;

    // The Start acknowledgement precedes asynchronous FGS admission. Poll the
    // durable native checkpoint once so an unacknowledged launch is never
    // mistaken for a confirmed JS recording interval.
    const observedStatusPromise = getNativeWorkoutStatus();
    if (observedStatusPromise) {
      try {
        const observedStatus = await observedStatusPromise;
        if (observedStatus.sessionId === sessionId) {
          await reconcileNativeWorkoutState(observedStatus);
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : "Unable to confirm Android recorder state";
        setSyncMessage(`Android accepted the workout start. ${detail}`);
      }
    }
    if (!isStillMutableSession(sessionId)) return false;

    // The command has already made Android the durable recorder. An initial
    // buffer read is merely a catch-up optimization; treating its transient
    // failure as a failed Start would write a local-only pause while GPS keeps
    // recording, which can later misclassify real active time as paused.
    try {
      await drainNativeLocations(sessionId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to read the first native GPS buffer";
      setSyncMessage(`GPS recording continues in Android's local buffer. ${detail}`);
    }
    return isStillMutableSession(sessionId);
  }, [
    drainNativeLocations,
    ensureRecordingPermissions,
    isStillMutableSession,
    queueNativeStartOrResume,
    reconcileNativeWorkoutState,
  ]);

  const resumeNativeTracking = useCallback(async (sessionId: string): Promise<NativeWorkoutStatus | null> => {
    if (!isStillMutableSession(sessionId)) return null;
    if (!await ensureRecordingPermissions(true, true)) return null;
    if (!isStillMutableSession(sessionId)) return null;
    try {
      const status = await queueNativeStartOrResume(async () => {
        if (!isStillMutableSession(sessionId)) return null;
        // A new canonical record can be paused because the initial Android
        // permission/service launch was denied before native `begin()` ran.
        // Resume is the next visible user action, so create that same session
        // instead of issuing an impossible native Resume against idle state.
        const checkpoint = await getNativeWorkoutStatus();
        // A native Start can checkpoint then fail while launching its service.
        // In that case Android already owns an open recovery boundary even
        // though beginWorkout's fallback pause may have been written later.
        // Repair that boundary before Resume closes the native ledger, or the
        // early part of the unavailable interval would be permanently omitted.
        if (checkpoint && needsNativePauseReconciliationBeforeResume(sessionId, checkpoint)) {
          await reconcileNativeWorkoutState(checkpoint);
          if (!isStillMutableSession(sessionId)) return null;
        }
        const decision = decideNativeResume(sessionId, checkpoint);
        if (decision === "terminal") {
          throw new Error("Android already stopped this workout. Choose Finish to save its local result before starting another one.");
        }
        if (decision === "conflict") {
          throw new Error("Android has a different active workout. Recover or finish it before resuming this one.");
        }
        return decision === "resume" ? resumeNativeWorkout() : startNativeWorkout(sessionId);
      });
      if (!status || status.accepted === false || status.phase === "recovery_required" || !isStillMutableSession(sessionId)) return null;
      const confirmedStatus = await waitForNativePhase(sessionId, "recording");
      if (!isStillMutableSession(sessionId)) return null;
      return isStillMutableSession(sessionId) ? confirmedStatus : null;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Android's native recorder could not resume";
      setSyncMessage(`Workout remains saved locally. ${detail}`);
      return null;
    }
  }, [
    ensureRecordingPermissions,
    isStillMutableSession,
    queueNativeStartOrResume,
    reconcileNativeWorkoutState,
    waitForNativePhase,
  ]);

  const attachToNativeTracking = useCallback(async (sessionId: string): Promise<boolean> => {
    const status = await getNativeWorkoutStatus();
    if (!status) return false;
    await reconcileNativeWorkoutState(status);
    if (!isStillMutableSession(sessionId)) return false;
    if (status.sessionId !== sessionId) return false;
    if (status.phase !== "recording" || status.recoveryRequired || !status.serviceRunning) return false;
    await drainNativeLocations(sessionId);
    return true;
  }, [drainNativeLocations, isStillMutableSession, reconcileNativeWorkoutState]);

  useEffect(() => {
    const stateSubscription = subscribeToNativeWorkoutState((status) => {
      void reconcileNativeWorkoutState(status);
    });
    const locationSubscription = subscribeToNativeWorkoutLocations((location) => {
      // Event payload delivery is best-effort under React Native's bridgeless
      // runtime. It only wakes the serialized durable-buffer drain; consuming
      // this payload directly could skip older sequence numbers.
      void drainNativeLocations(location.sessionId).catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : "Unable to read native GPS points";
        setSyncMessage(`Recording continues in Android's local buffer. ${detail}`);
      });
    });
    return () => {
      stateSubscription?.remove();
      locationSubscription?.remove();
    };
  }, [drainNativeLocations, reconcileNativeWorkoutState]);

  // Notification controls can change native state while JavaScript is paused
  // or reloading. Poll the small durable checkpoint as well as location rows.
  useEffect(() => {
    if (!activeWorkout?.workoutId || activeWorkout.trackingMode !== "native") return;
    const reconcile = () => {
      const statusPromise = getNativeWorkoutStatus();
      if (!statusPromise) return;
      void statusPromise.then(reconcileNativeWorkoutState).catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : "Unable to read Android workout state";
        setSyncMessage(`The local workout is preserved. ${detail}`);
      });
    };
    reconcile();
    const interval = setInterval(reconcile, 3_000);
    return () => clearInterval(interval);
  }, [activeWorkout?.trackingMode, activeWorkout?.workoutId, reconcileNativeWorkoutState]);

  // Events make the live UI feel immediate, but the native foreground service
  // is authoritative. Re-drain its durable buffer so a React reload, a missed
  // bridge event, or an Android scheduling delay never strands a route point.
  useEffect(() => {
    if (!activeWorkout?.workoutId || activeWorkout.trackingMode !== "native" || activeWorkout.status !== "recording") return;
    const drain = () => {
      void drainNativeLocations(activeWorkout.workoutId).catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : "Unable to read native GPS points";
        setSyncMessage(`Recording continues in Android's local buffer. ${detail}`);
      });
    };
    drain();
    const interval = setInterval(drain, 3_000);
    return () => clearInterval(interval);
  }, [activeWorkout?.status, activeWorkout?.trackingMode, activeWorkout?.workoutId, drainNativeLocations]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const recording = await getRecordingWorkout();
        if (cancelled) return;
        activeWorkoutRef.current = recording;
        setActiveWorkout(recording);
        const timing = recording ? timingAt(recording) : undefined;
        setElapsedSeconds(timing?.durationSeconds ?? 0);
        setMovingSeconds(timing?.movingSeconds ?? 0);
        await refreshWorkouts();
        await refreshLocalGoals();
        await refreshTrainingCalendar();
        await refreshStructuredWorkoutTemplates();
        await refreshRoutePrivacyZones();
        if (cancelled) return;

        if (recording?.status === "recording") {
          const resumed = recording.trackingMode === "native" && nativeEngineAvailable
            ? await attachToNativeTracking(recording.workoutId)
            : await startExpoLocationWatch(false, recording.workoutId);
          if (!resumed && !cancelled) {
            setSyncMessage(recording.trackingMode === "native"
              ? "We recovered an open native workout. Resume or finish it from Neuron."
              : "We recovered an open workout. Tap Pause, then Resume when location access is ready.");
          }
        }
      } catch (error) {
        if (cancelled) return;
        const detail = error instanceof Error ? error.message : "Neuron could not read local workout storage safely.";
        const message = `${detail} Recording controls are paused until the local data can be recovered; no workout was changed.`;
        setStorageRecoveryError(message);
        setSyncMessage(message);
        setIsLoadingGoals(false);
        setIsLoadingCalendar(false);
        setIsLoadingStructuredTemplates(false);
        setIsLoadingRoutePrivacyZones(false);
        // Completed cards and metadata do not parse route JSON, so preserve
        // access to healthy history even if one old/active trace is malformed.
        try {
          await refreshWorkouts();
        } catch {
          // The banner above remains the truthful recovery path if SQLite
          // itself cannot be opened.
        }
      } finally {
        if (!cancelled) setIsReady(true);
      }
    })();

    return () => {
      cancelled = true;
      stopLocationWatch();
    };
  }, [attachToNativeTracking, nativeEngineAvailable, refreshLocalGoals, refreshRoutePrivacyZones, refreshStructuredWorkoutTemplates, refreshTrainingCalendar, refreshWorkouts, startExpoLocationWatch, stopLocationWatch]);

  // Goal windows are time-bound even while no workout is saved. A lightweight
  // clock refreshes their honest fixed-window status without polling storage.
  useEffect(() => {
    if (!isAppVisible) return;
    setGoalProgressClock(Date.now());
    const ticker = setInterval(() => setGoalProgressClock(Date.now()), 60_000);
    return () => clearInterval(ticker);
  }, [isAppVisible]);

  useEffect(() => {
    if (!activeWorkout?.workoutId || !isAppVisible) return;

    const tick = () => {
      const current = activeWorkoutRef.current;
      if (!current) return;
      const timing = timingAt(current);
      // Keep the pause anchor intact while a session is paused. The accumulated pause total is
      // committed only when the user resumes or finishes; otherwise each timer tick would add
      // the same in-progress pause again.
      const nextWorkout = current.status === "paused"
        ? { ...current, durationSeconds: timing.durationSeconds, movingSeconds: timing.movingSeconds }
        : { ...current, ...timing };
      activeWorkoutRef.current = nextWorkout;
      setActiveWorkout(nextWorkout);
      setElapsedSeconds(timing.durationSeconds);
      setMovingSeconds(timing.movingSeconds);

    };

    tick();
    const ticker = setInterval(tick, 1000);
    return () => clearInterval(ticker);
  }, [activeWorkout?.workoutId, isAppVisible]);

  const beginWorkout = async (plan?: PhoneWorkoutPlan) => {
    // State rendering is asynchronous, so a double tap could otherwise pass
    // the visible `activeWorkout` check twice and create two local UUIDs.
    // This ref is claimed before the first permission/storage await.
    if (startingWorkoutInProgress.current || finalizingWorkoutId.current !== null) return;
    if (storageRecoveryError) {
      Alert.alert("Local storage needs attention", storageRecoveryError);
      return;
    }
    startingWorkoutInProgress.current = true;
    setIsStartingWorkout(true);
    try {
      if (activeWorkoutRef.current !== null) {
        Alert.alert("A workout is already open", "Finish the saved workout before starting another one.");
        return;
      }

      const trackingMode = nativeEngineAvailable ? "native" : "expo";
      if (plan && !isNativeWorkoutPlayerAvailable()) {
        Alert.alert("Native player unavailable", "Install the updated Android build before starting this outline.");
        return;
      }
      if (!await ensureRecordingPermissions(true, trackingMode === "native")) {
        Alert.alert(
          "Location is needed",
          trackingMode === "native"
            ? "Neuron needs location and notification permission for Android's reliable active-workout recorder."
            : "Neuron needs foreground location permission to record a route and distance.",
        );
        return;
      }

      // Permission prompts yield the runtime. A recovered native checkpoint
      // may have attached while the prompt was open, so check again before
      // publishing a new canonical recording.
      if (activeWorkoutRef.current !== null) {
        Alert.alert("A workout is already open", "Finish the saved workout before starting another one.");
        return;
      }

      const startedAt = new Date().toISOString();
      const workout: LocalWorkout = {
        workoutId: Crypto.randomUUID(),
        batchId: Crypto.randomUUID(),
        source: "mobile",
        activityType: plan?.activity ?? selectedActivity,
        trackingMode,
        startedAt,
        durationSeconds: 0,
        movingSeconds: 0,
        pausedDurationSeconds: 0,
        nativeLastSequence: -1,
        nativePausedMsApplied: trackingMode === "native" ? 0 : undefined,
        distanceMeters: 0,
        samples: [],
        status: "recording",
        syncStatus: "pending",
      };
      if (plan) await prepareNativeWorkoutExecution(workout.workoutId, plan);
      try {
        await persistActiveWorkout(workout);
      } catch (error) {
        // No canonical record was admitted. Remove only this prepared outline,
        // without touching any recorder that may have appeared concurrently.
        if (plan) {
          try { await clearNativeWorkoutExecution(workout.workoutId); }
          catch {
            throw new Error("The local workout could not be saved and its prepared outline could not be removed. No GPS recording was started; the outline remains in local storage.");
          }
        }
        throw error;
      }
      navigateTo("today");
      if (plan) setSelectedActivity(plan.activity);
      setElapsedSeconds(0);
      setMovingSeconds(0);

      const trackingStarted = trackingMode === "native"
        ? await startNativeTracking(workout.workoutId, plan)
        : await startExpoLocationWatch(false, workout.workoutId);
      if (!trackingStarted) {
        if (!isStillMutableSession(workout.workoutId)) return;
        // Native Start can durably checkpoint then fail during foreground
        // admission. Reconcile that native recovery boundary before falling
        // back to a JS pause timestamp, otherwise the later fallback write
        // would hide the conservative Android boundary.
        if (trackingMode === "native") {
          const nativeCheckpointPromise = getNativeWorkoutStatus();
          if (nativeCheckpointPromise) {
            const nativeCheckpoint = await nativeCheckpointPromise;
            if (nativeCheckpoint.sessionId === workout.workoutId && nativeCheckpoint.isActive) {
              await reconcileNativeWorkoutState(nativeCheckpoint);
              if (!isStillMutableSession(workout.workoutId)) return;
              // Android now owns an active (possibly recovery-paused)
              // checkpoint, so never overwrite its native boundary with a
              // fallback JavaScript timestamp.
              return;
            }
          }
        }
        const paused: LocalWorkout = { ...workout, status: "paused", pausedAt: new Date().toISOString() };
        await persistActiveWorkout(paused);
        setSyncMessage("The new workout is stored safely, but GPS is paused until location tracking is available.");
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to start the local workout";
      Alert.alert("Workout was not started", detail);
    } finally {
      startingWorkoutInProgress.current = false;
      setIsStartingWorkout(false);
    }
  };

  const pauseWorkout = async () => {
    const current = activeWorkoutRef.current;
    // Finish owns the terminal state transition. A stale Pause/Resume action
    // during its native stop/drain could otherwise enqueue an older UPSERT
    // after the completed canonical record.
    if (!current || current.status !== "recording" || finalizingWorkoutId.current !== null) return;

    if (current.trackingMode === "native") {
      try {
        await nativeStartResumeChain.current;
        if (!isStillMutableSession(current.workoutId)) return;
        const status = await pauseNativeWorkout();
        if (!isStillMutableSession(current.workoutId)) return;
        if (status.accepted === false) {
          setSyncMessage("Android needs recovery before it can pause. The local workout was preserved safely.");
          return;
        }
        const pausedStatus = await waitForNativePhase(current.workoutId, "paused");
        if (!isStillMutableSession(current.workoutId)) return;
        await reconcileNativeWorkoutState(pausedStatus);
        return;
      } catch (error) {
        const detail = error instanceof Error ? error.message : "Unable to pause Android's recorder";
        Alert.alert("Pause was not confirmed", detail);
        return;
      }
    } else {
      stopLocationWatch();
    }
    // Let a callback that was already queued before the watch stopped commit
    // first. Capture its newer canonical state rather than writing an older
    // recording snapshot over the final route point.
    await locationWriteChain.current;
    if (!isStillMutableSession(current.workoutId)) return;
    const latest = activeWorkoutRef.current;
    if (!latest || latest.workoutId !== current.workoutId || latest.status !== "recording") return;
    const timing = timingAt(latest);
    const paused: LocalWorkout = {
      ...latest,
      ...timing,
      status: "paused",
      pausedAt: new Date().toISOString(),
    };
    await persistActiveWorkout(paused);
    setElapsedSeconds(paused.durationSeconds);
    setMovingSeconds(paused.movingSeconds);
    setSyncMessage("Workout paused. It remains safely recoverable on this phone.");
  };

  const resumeWorkout = async () => {
    const current = activeWorkoutRef.current;
    if (!current || current.status !== "paused" || finalizingWorkoutId.current !== null) return;

    if (current.trackingMode === "native") {
      const resumedStatus = await resumeNativeTracking(current.workoutId);
      if (!isStillMutableSession(current.workoutId)) return;
      if (!resumedStatus) {
        const status = await getNativeWorkoutStatus();
        if (status?.stoppedSessionId === current.workoutId) {
          Alert.alert("Workout already stopped", "Android stopped this workout. Choose Finish to save its local result before starting another one.");
        } else {
          Alert.alert("Location still unavailable", "Your workout is safe. Allow location access, then tap Resume again.");
        }
        return;
      }
      // Reuse the one serialized native-status merger for command-first and
      // event-first delivery. It advances the durable pause watermark and
      // repairs the canonical state before it drains any resumed GPS row.
      await reconcileNativeWorkoutState(resumedStatus);
      if (!isStillMutableSession(current.workoutId)) return;
      const latest = activeWorkoutRef.current;
      if (latest?.workoutId === current.workoutId && latest.status === "paused") {
        setSyncMessage("Android resumed GPS, but Neuron is waiting for its durable transition time before changing local active time.");
        return;
      }
      setSyncMessage("GPS recording resumed. Your route and analytics remain on this phone by default.");
      return;
    }

    if (!isStillMutableSession(current.workoutId)) return;
    const resumedTiming = timingAt(current);
    const resumed: LocalWorkout = {
      ...current,
      ...resumedTiming,
      status: "recording",
      pausedAt: undefined,
      pausedDurationSeconds: resumedTiming.pausedDurationSeconds,
    };
    await persistActiveWorkout(resumed);
    const trackingStarted = await startExpoLocationWatch(true, current.workoutId);
    if (!isStillMutableSession(current.workoutId)) return;
    if (!trackingStarted) {
      const latest = activeWorkoutRef.current;
      if (!isStillMutableSession(current.workoutId) || !latest || latest.workoutId !== current.workoutId || latest.status !== "recording") return;
      const pausedAgain: LocalWorkout = { ...latest, status: "paused", pausedAt: new Date().toISOString() };
      await persistActiveWorkout(pausedAgain);
      Alert.alert("Location still unavailable", "Your workout is safe. Allow location access, then tap Resume again.");
      return;
    }
    setSyncMessage("GPS recording resumed. Your route and analytics remain on this phone by default.");
  };

  const finishWorkout = async () => {
    const initialWorkout = activeWorkoutRef.current;
    if (!initialWorkout || finalizingWorkoutId.current) return;
    finalizingWorkoutId.current = initialWorkout.workoutId;
    setIsFinishingWorkout(true);

    try {
      let nativeFinishStatus: NativeWorkoutStatus | null = null;
      if (initialWorkout.trackingMode === "native") {
        // A Start/Resume that began before Finish either completes first so we
        // can stop its service, or observes this finalization fence and never
        // launches after the canonical workout has closed.
        await nativeStartResumeChain.current;
        const nativeStatus = await getNativeWorkoutStatus();
        if (nativeStatus?.stoppedSessionId === initialWorkout.workoutId) {
          nativeFinishStatus = nativeStatus;
        }
        if (nativeStatus?.sessionId === initialWorkout.workoutId) {
          nativeFinishStatus = await stopNativeWorkout();
          await waitForNativeStop(initialWorkout.workoutId);
          // The command acknowledgement can precede service handling. Read the
          // durable terminal handoff after the stop poll rather than using the
          // later JavaScript completion time as an activity boundary.
          const stoppedStatus = await getNativeWorkoutStatus();
          if (stoppedStatus?.stoppedSessionId === initialWorkout.workoutId) {
            nativeFinishStatus = stoppedStatus;
          }
        }
        const terminalStatus = nativeFinishStatus?.stoppedSessionId === initialWorkout.workoutId
          ? nativeFinishStatus
          : null;
        if (terminalStatus) {
          const beforeTerminalDrain = activeWorkoutRef.current ?? initialWorkout;
          const stoppedAtMs = nativePausedOrStoppedBoundaryMs(beforeTerminalDrain, terminalStatus);
          // Finish claims the finalization fence, so regular native-state
          // reconciliation intentionally does not run. Repair the same ledger
          // here *before* copying final rows: a stale JS pausedAt may span a
          // missed native resume and would otherwise turn active GPS time into
          // pause time (or double-count it) during the terminal drain.
          const terminalTiming = timingWithNativeClosedPauseLedger(
            beforeTerminalDrain,
            terminalStatus,
            stoppedAtMs,
            true,
          );
          await persistActiveWorkout({
            ...beforeTerminalDrain,
            ...terminalTiming,
            status: "paused",
            pausedAt: isoAtMs(stoppedAtMs),
            nativeOpenPauseStartedAtMs: undefined,
            nativeLastTransitionAtMs: Math.max(
              finiteTimestamp(beforeTerminalDrain.nativeLastTransitionAtMs) ?? stoppedAtMs,
              stoppedAtMs,
            ),
          });
        }
        await drainNativeLocations(initialWorkout.workoutId);
      } else {
        stopLocationWatch();
      }

      // Flush all pending point/state work before committing completion. This
      // matters for a final callback from Expo or a terminal native event.
      await locationWriteChain.current;
      await nativeStateChain.current;

      const current = activeWorkoutRef.current ?? initialWorkout;
      const finishedAtMs = current.trackingMode === "native"
        ? nativeFinishStatus
          ? nativePausedOrStoppedBoundaryMs(current, nativeFinishStatus)
          : safeNativeBoundaryMs(current, [], true) ?? workoutStartedAtMs(current)
        : Date.now();
      const timing = current.trackingMode === "native" &&
        nativeFinishStatus?.stoppedSessionId === current.workoutId
        ? timingWithNativeClosedPauseLedger(current, nativeFinishStatus, finishedAtMs, true)
        : timingAt(current, finishedAtMs);
      const completed: LocalWorkout = {
        ...current,
        ...timing,
        endedAt: isoAtMs(finishedAtMs),
        status: "completed",
        pausedAt: undefined,
        pausedDurationSeconds: timing.pausedDurationSeconds,
        nativeOpenPauseStartedAtMs: undefined,
        nativePausedMsApplied: current.trackingMode === "native" && nativeFinishStatus
          ? nativePauseWatermarkAfterStatus(current, nativeFinishStatus, true)
          : current.nativePausedMsApplied,
        nativeLastTransitionAtMs: current.trackingMode === "native" && nativeFinishStatus
          ? Math.max(
            finiteTimestamp(current.nativeLastTransitionAtMs) ?? finishedAtMs,
            finishedAtMs,
          )
          : current.nativeLastTransitionAtMs,
        syncStatus: "pending",
      };
      await persistWorkout(completed);
      let clearedNativeSafetyBuffer = true;
      if (completed.trackingMode === "native") {
        try {
          // Canonical Expo SQLite has committed successfully, so raw native
          // points are no longer needed for crash recovery and may be removed.
          await clearNativeWorkoutLocations(completed.workoutId);
        } catch {
          // Retaining a duplicate safety buffer is preferable to ever dropping a
          // route. It is isolated to this device and can be cleaned later.
          clearedNativeSafetyBuffer = false;
        }
      }
      activeWorkoutRef.current = null;
      setActiveWorkout(null);
      setElapsedSeconds(completed.durationSeconds);
      setMovingSeconds(completed.movingSeconds);
      await refreshWorkouts();
      navigateTo("history");
      setSyncMessage(clearedNativeSafetyBuffer
        ? "Workout safely stored and analyzed locally. No Neuron server was used."
        : "Workout is stored locally. Its protected native safety buffer was retained for a later cleanup.");
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to safely finish Android's recorder";
      Alert.alert("Finish was not confirmed", detail);
    } finally {
      if (finalizingWorkoutId.current === initialWorkout.workoutId) {
        finalizingWorkoutId.current = null;
        setIsFinishingWorkout(false);
      }
    }
  };

  const clearCompletedHistory = async () => {
    if (clearHistoryInProgress.current) return;
    clearHistoryInProgress.current = true;
    setIsClearingHistory(true);
    let deletedCount = 0;
    let selectedCount = 0;
    let terminalHandoffCleanupFailed = false;
    let calendarCompletionEvidenceClearedCount = 0;
    let calendarCompletionEvidenceCleanupFailed = false;
    try {
      // Settle all live recorder work before entering the shared canonical
      // mutation gate. New writes wait behind it, so this privacy action gets
      // one exact completed-ID snapshot without sharing a SQLite transaction
      // with a GPS save.
      // If a calendar action was accepted first, let it finish its own
      // on-device transaction before the deletion snapshot. Any calendar
      // action initiated after this flag was claimed is disabled/ignored.
      await calendarMutationChain.current;
      await nativeStateChain.current;
      await nativeDrainChain.current;
      await locationWriteChain.current;
      await workoutSaveChain.current;

      const result = await clearCompletedWorkoutsAfterSafetyBufferCleanup(
        nativeEngineAvailable
          ? async (workoutId) => {
            await clearNativeWorkoutLocations(workoutId);
            if (isNativeWorkoutPlayerAvailable()) await clearNativeWorkoutExecution(workoutId);
          }
          : null,
      );
      selectedCount = result.selectedCount;
      deletedCount = result.deletedCount;
      if (!selectedCount) {
        setSyncMessage("There are no completed local workouts to remove. An active workout, if any, remains protected.");
        return;
      }

      // This metadata is removed only after the matching canonical IDs commit.
      // A no-op means Android has a newer or unrelated terminal handoff, which
      // this history action must never erase speculatively.
      if (nativeEngineAvailable) {
        for (const workoutId of result.deletedWorkoutIds) {
          try {
            await clearNativeWorkoutTerminalHandoff(workoutId);
          } catch {
            terminalHandoffCleanupFailed = true;
          }
        }
      }

      // A calendar plan is separate local data, but a completion ID/time is
      // workout-history evidence. Once this exact canonical workout deletion
      // commits, transition only its matching completion links to an explicit
      // cleared state. The atomic calendar mutation prevents stale plan UI
      // from overwriting entries created or moved by another local surface.
      if (result.deletedWorkoutIds.length) {
        try {
          const savedCalendar = await queueCalendarStorageOperation(
            () => mutateTrainingCalendarEntries((entries) => {
              const cleared = clearTrainingCalendarCompletedWorkoutIds(entries, result.deletedWorkoutIds);
              if (!cleared.ok) throw new Error(cleared.message);
              calendarCompletionEvidenceClearedCount = cleared.changedEntryIds.length;
              return cleared.entries;
            }),
          );
          setTrainingCalendarEntries(savedCalendar);
          setCalendarStorageError(null);
        } catch {
          // Canonical workout deletion has already committed. Never disguise a
          // calendar cleanup failure as a successful privacy purge; leave the
          // untouched journal recoverable and report the residual boundary.
          calendarCompletionEvidenceCleanupFailed = true;
        }
      }

      await refreshWorkouts();
      closeSelectedWorkoutDetail();
      const retainedCount = selectedCount - deletedCount;
      const historyMessage = retainedCount === 0
        ? `${deletedCount} completed workout${deletedCount === 1 ? " was" : "s were"} removed from this phone after local safety-buffer cleanup. Any future companion copy is not affected.`
        : `${deletedCount} selected completed workout${deletedCount === 1 ? " was" : "s were"} removed from this phone. ${retainedCount} changed during removal and remained local; no newer workout was selected.`;
      const calendarEvidenceMessage = calendarCompletionEvidenceCleanupFailed
        ? " Calendar completion evidence could not be cleared; it remains visible until local calendar storage is repaired."
        : calendarCompletionEvidenceClearedCount > 0
          ? ` ${calendarCompletionEvidenceClearedCount} matching calendar completion ${calendarCompletionEvidenceClearedCount === 1 ? "link was" : "links were"} cleared; planned titles and dates remain.`
          : "";
      const terminalHandoffMessage = terminalHandoffCleanupFailed
        ? " Canonical workout data was removed, but Android terminal metadata could not be cleared; reopen Neuron before recording again."
        : "";
      setSyncMessage(`${historyMessage}${calendarEvidenceMessage}${terminalHandoffMessage}`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unable to clear completed local history";
      Alert.alert(
        deletedCount > 0 ? "Workout history was removed, but cleanup needs attention" : "Local history was not cleared",
        deletedCount > 0
          ? `${deletedCount} selected canonical workout${deletedCount === 1 ? " was" : "s were"} removed after safety-buffer cleanup. ${detail}`
          : `No canonical workout was removed. ${detail}`,
      );
    } finally {
      clearHistoryInProgress.current = false;
      setIsClearingHistory(false);
    }
  };

  const confirmClearCompletedHistory = () => {
    if (clearHistoryInProgress.current) return;
    const completedCount = workouts.filter((workout) => workout.status === "completed").length;
    if (completedCount === 0) {
      setSyncMessage("There are no completed local workouts to remove. An active workout, if any, remains protected.");
      return;
    }
    Alert.alert(
      "Clear completed local history?",
      `This permanently removes ${completedCount} completed workout${completedCount === 1 ? "" : "s"} from this phone. Matching native safety buffers and recorded outlines/laps are cleared first; if cleanup cannot complete, canonical workouts remain so you can retry. Matching calendar completion IDs and times are cleared too; planned titles and dates remain as local plan data. An active workout stays protected. This does not delete a future companion or web copy.`,
      [
        { text: "Keep history", style: "cancel" },
        { text: "Clear from this phone", style: "destructive", onPress: () => void clearCompletedHistory() },
      ],
    );
  };

  if (!isReady) {
    return <View style={styles.loading}><ActivityIndicator color={COLORS.moss} size="large" /></View>;
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <View style={styles.topBar}>
        <View style={styles.brandLockup}><View style={styles.mark}><Text style={styles.markText}>n</Text></View><Text style={styles.brand}>neuron</Text></View>
        <Pressable accessibilityRole="button" accessibilityLabel="Open privacy and device settings" onPress={() => navigateTo("settings")} style={({ pressed }) => [styles.devicePill, pressed && styles.pressed]}>
          <View style={styles.syncDot} /><Text style={styles.devicePillText}>On device</Text>
        </Pressable>
      </View>
      {activeWorkout && tab !== "today" && <Pressable accessibilityRole="button" accessibilityLabel="Return to active workout controls" onPress={() => navigateTo("today")} style={({ pressed }) => [styles.liveBanner, pressed && styles.pressed]}>
        <Text style={styles.liveBannerText}>{activeWorkout.status === "paused" ? "Paused" : "Recording"} · {formatDuration(movingSeconds)} · {formatDistance(activeWorkout.distanceMeters)}</Text><Text style={styles.liveBannerAction}>Open →</Text>
      </Pressable>}
      <FlatList
        ref={listRef}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        data={tab === "history" ? workouts.filter((workout) => workout.status === "completed") : tab === "today" ? workouts.filter((workout) => workout.status === "completed").slice(0, 3) : []}
        keyExtractor={(workout) => workout.workoutId}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <>
            <Text style={styles.eyebrow}>{tab === "today" ? new Date(goalProgressClock).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" }).toUpperCase() : APP_TABS.find((item) => item.id === tab)?.label.toUpperCase()}</Text>
            <Text style={styles.title}>{TAB_COPY[tab].title}</Text>
            <Text style={styles.subtitle}>{TAB_COPY[tab].subtitle}</Text>
            {storageRecoveryError && <View accessibilityRole="alert" style={styles.storageWarning}><Text style={styles.storageWarningTitle}>LOCAL STORAGE NEEDS ATTENTION</Text><Text style={styles.storageWarningText}>{storageRecoveryError}</Text></View>}

            {tab === "today" && <>
            {!activeWorkout && <View style={styles.activityPicker}>
              {(Object.keys(ACTIVITY_LABELS) as WorkoutActivityType[]).map((activityType) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: selectedActivity === activityType, disabled: isStartingWorkout || storageRecoveryError !== null }}
                  disabled={isStartingWorkout || storageRecoveryError !== null}
                  key={activityType}
                  onPress={() => setSelectedActivity(activityType)}
                  style={({ pressed }) => [
                    styles.activityChip,
                    selectedActivity === activityType && styles.activityChipSelected,
                    (pressed || isStartingWorkout || storageRecoveryError !== null) && styles.pressed,
                  ]}
                >
                  <Text style={[styles.activityChipText, selectedActivity === activityType && styles.activityChipTextSelected]}>{ACTIVITY_LABELS[activityType]}</Text>
                </Pressable>
              ))}
            </View>}

            <View style={activeWorkout ? styles.recordingPanel : styles.startPanel}>
              <View style={styles.panelCopy}>
                <Text style={styles.panelLabel}>{activeWorkout ? activeWorkout.status === "paused" ? "WORKOUT PAUSED" : "RECORDING NOW" : "READY WHEN YOU ARE"}</Text>
                <Text style={styles.panelTitle}>{activeWorkout ? formatDistance(activeWorkout.distanceMeters) : `Let's ${activityNoun(selectedActivity)}.`}</Text>
                {activeWorkout ? <View style={styles.liveMetricRow}>
                  <View style={styles.liveMetric}><Text style={styles.liveMetricValue}>{formatDuration(movingSeconds)}</Text><Text style={styles.liveMetricLabel}>active time</Text></View>
                  <View style={styles.liveMetric}><Text style={styles.liveMetricValue}>{formatPace(activeWorkout.distanceMeters, movingSeconds)}</Text><Text style={styles.liveMetricLabel}>average pace</Text></View>
                </View> : <Text style={styles.panelDetail}>Find your rhythm. We’ll keep your route.</Text>}
                {activeWorkout && <Text style={styles.elapsedDetail}>{formatDuration(elapsedSeconds)} elapsed · {activeWorkout.samples.length === 0 ? "Waiting for GPS" : `${activeWorkout.samples.length} GPS points`}</Text>}
              </View>
              {activeWorkout ? <View style={styles.recordingActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: isFinishingWorkout }}
                  disabled={isFinishingWorkout}
                  onPress={() => void (activeWorkout.status === "paused" ? resumeWorkout() : pauseWorkout())}
                  style={({ pressed }) => [styles.pauseButton, (pressed || isFinishingWorkout) && styles.pressed]}
                >
                  <Text style={styles.pauseButtonText}>{activeWorkout.status === "paused" ? "Resume" : "Pause"}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ disabled: isFinishingWorkout }}
                  disabled={isFinishingWorkout}
                  onPress={() => void finishWorkout()}
                  style={({ pressed }) => [styles.finishButton, (pressed || isFinishingWorkout) && styles.pressed]}
                >
                  <Text style={styles.finishButtonText}>{isFinishingWorkout ? "Saving…" : "Finish"}</Text>
                </Pressable>
              </View> : <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: isStartingWorkout || storageRecoveryError !== null }}
                disabled={isStartingWorkout || storageRecoveryError !== null}
                onPress={() => void beginWorkout()}
                style={({ pressed }) => [styles.startButton, (pressed || isStartingWorkout || storageRecoveryError !== null) && styles.pressed]}
              >
                <Text style={styles.startButtonText}>{isStartingWorkout ? "Starting…" : `Start ${activityNoun(selectedActivity)}  →`}</Text>
              </Pressable>}
            </View>

            {activeWorkout?.trackingMode === "native" && isNativeWorkoutPlayerAvailable() && <PhoneWorkoutPlayerPanel sessionId={activeWorkout.workoutId} live controlsEnabled={!isFinishingWorkout && activeWorkout.status === "recording"} />}
            <View style={styles.weekOverview}>
              <View style={styles.overviewHeading}><Text style={styles.overviewTitle}>Your last 7 days</Text><Pressable accessibilityRole="button" accessibilityLabel="See all activity progress" onPress={() => navigateTo("progress")} style={styles.inlineLink}><Text style={styles.inlineLinkText}>View progress →</Text></Pressable></View>
              <View style={styles.overviewMetrics}>
                <View style={styles.overviewMetric}><Text style={styles.overviewValue}>{formatDistance(localAnalytics.activity.sevenDays.distanceMeters)}</Text><Text style={styles.overviewLabel}>distance</Text></View>
                <View style={styles.overviewMetric}><Text style={styles.overviewValue}>{formatActiveTime(localAnalytics.activity.sevenDays.movingSeconds)}</Text><Text style={styles.overviewLabel}>active time</Text></View>
                <View style={styles.overviewMetric}><Text style={styles.overviewValue}>{localAnalytics.activity.sevenDays.activeDays}</Text><Text style={styles.overviewLabel}>active days</Text></View>
              </View>
            </View>
            <View style={styles.shortcutRow}>
              <Pressable accessibilityRole="button" accessibilityLabel="Open training calendar and saved sessions" onPress={() => navigateTo("plan")} style={({ pressed }) => [styles.shortcutCard, pressed && styles.pressed]}><Text style={styles.shortcutSymbol}>＋</Text><Text style={styles.shortcutTitle}>Make a plan</Text><Text style={styles.shortcutCopy}>A session to look forward to</Text></Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Open goals and personal challenges" onPress={() => navigateTo("progress")} style={({ pressed }) => [styles.shortcutCard, styles.shortcutCardAccent, pressed && styles.pressed]}><Text style={styles.shortcutSymbol}>↗</Text><Text style={styles.shortcutTitle}>Find your focus</Text><Text style={styles.shortcutCopy}>Goals that move with you</Text></Pressable>
            </View>
            </>}

            {tab === "settings" && <View style={styles.syncRow}>
              <View style={styles.syncDot} /><View style={styles.syncCopy}><Text style={styles.syncTitle}>Private on this phone</Text><Text accessibilityLiveRegion="polite" style={styles.syncDetail}>{syncMessage}</Text></View>
            </View>}

            {tab === "progress" && <><TrainingTrendsPanel workouts={workouts} /><GearPanel refreshKey={workouts} /></>}
            {tab === "progress" && <View style={styles.goalsSection}>
              <View style={styles.goalsHeading}>
                <View><Text style={styles.eyebrow}>YOUR FOCUS</Text><Text style={styles.sectionTitle}>Local goals</Text></View>
                <Text style={styles.localOnlyTag}>ON DEVICE</Text>
              </View>
              {isLoadingGoals ? <View style={styles.goalsLoading}><ActivityIndicator color={COLORS.moss} /><Text style={styles.goalsLoadingText}>Opening local goals…</Text></View> : goalStorageError ? <View style={styles.goalError}>
                <Text style={styles.goalErrorTitle}>Local goals need attention</Text>
                <Text style={styles.goalErrorCopy}>{goalStorageError}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Retry opening local goals" onPress={() => void refreshLocalGoals()} style={({ pressed }) => [styles.goalRetryButton, pressed && styles.pressed]}><Text style={styles.goalRetryText}>Try again</Text></Pressable>
              </View> : <>
                {standardGoalProgress.length > 0 ? <View style={styles.goalList}>
                  {standardGoalProgress.map((progress) => <LocalGoalProgressCard
                    key={progress.definition.goalId}
                    progress={progress}
                    kind="goal"
                    isSaving={isSavingGoal || isClearingHistory}
                    onRemove={confirmRemoveLocalGoal}
                  />)}
                </View> : <View style={styles.goalEmpty}>
                  <Text style={styles.goalEmptyTitle}>Pick one small, clear target.</Text>
                  <Text style={styles.goalEmptyCopy}>Goals are optional and stay on this phone. They count only completed local workouts in their saved time window.</Text>
                </View>}

                <View style={styles.goalCreatePanel}>
                  <Text style={styles.goalCreateTitle}>ADD A WEEKLY GOAL</Text>
                  <Text style={styles.goalCreateCopy}>Choose a target for this week, starting Monday. You can update your choice at any time.</Text>
                  <View style={styles.goalPresetRow}>
                    {WEEKLY_GOAL_PRESETS.map((preset) => {
                      const currentPresetGoalId = weeklyGoalFromPreset(preset, new Date(goalProgressClock)).goalId;
                      const isSaved = localGoalDefinitions.some((goal) => goal.goalId === currentPresetGoalId);
                      return <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${isSaved ? "Update" : "Add"} ${preset.title} local goal`}
                        accessibilityState={{ disabled: isSavingGoal || isClearingHistory, selected: isSaved, busy: isSavingGoal }}
                        disabled={isSavingGoal || isClearingHistory}
                        key={preset.metric}
                        onPress={() => void saveWeeklyGoal(preset)}
                        style={({ pressed }) => [styles.goalPresetButton, isSaved && styles.goalPresetButtonSaved, (pressed || isSavingGoal || isClearingHistory) && styles.pressed]}
                      ><Text style={[styles.goalPresetText, isSaved && styles.goalPresetTextSaved]}>{isSaved ? "Saved" : preset.shortLabel}</Text></Pressable>;
                    })}
                  </View>
                </View>
                <Text style={styles.goalsBoundary}>Goal progress is an on-device total, not a forecast, training-readiness score, or injury-risk assessment. Clearing completed workout history can change these totals.</Text>

                <View style={styles.challengesSection}>
                  <View style={styles.challengesHeading}>
                    <View><Text style={styles.eyebrow}>YOUR OWN PACE</Text><Text style={styles.sectionTitle}>Personal challenges</Text></View>
                    <Text style={styles.localOnlyTag}>SOLO</Text>
                  </View>
                  {personalChallengeProgress.length > 0 ? <View style={styles.goalList}>
                    {personalChallengeProgress.map((progress) => <LocalGoalProgressCard
                      key={progress.definition.goalId}
                      progress={progress}
                      kind="challenge"
                      isSaving={isSavingGoal || isClearingHistory}
                      onRemove={confirmRemoveLocalGoal}
                    />)}
                  </View> : <View style={styles.challengeEmpty}>
                    <Text style={styles.challengeEmptyTitle}>Choose a private 28-day objective.</Text>
                    <Text style={styles.challengeEmptyCopy}>It counts completed workouts already on this phone. There are no leaderboards, badges, or shared rankings.</Text>
                  </View>}
                  <View style={styles.challengeCreatePanel}>
                    <Text style={styles.challengeCreateTitle}>START A 28-DAY CHALLENGE</Text>
                    <Text style={styles.challengeCreateCopy}>Choose a 28-day focus beginning today. Completed workouts within its saved dates count toward your progress.</Text>
                    <View style={styles.challengePresetGrid}>
                      {LOCAL_PERSONAL_CHALLENGE_PRESETS.map((preset) => {
                        const currentChallenge = localPersonalChallengeFromPreset(preset, new Date(goalProgressClock));
                        const isSaved = localGoalDefinitions.some((goal) => goal.goalId === currentChallenge.goalId);
                        return <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`${isSaved ? "Choose saved" : "Start"} private personal challenge ${preset.title}`}
                          accessibilityState={{ disabled: isSavingGoal || isClearingHistory, selected: isSaved, busy: isSavingGoal }}
                          disabled={isSavingGoal || isClearingHistory}
                          key={preset.id}
                          onPress={() => void savePersonalChallenge(preset)}
                          style={({ pressed }) => [styles.challengePresetButton, isSaved && styles.challengePresetButtonSaved, (pressed || isSavingGoal || isClearingHistory) && styles.pressed]}
                        ><Text style={[styles.challengePresetText, isSaved && styles.challengePresetTextSaved]}>{isSaved ? "Saved" : preset.shortLabel}</Text></Pressable>;
                      })}
                    </View>
                  </View>
                  <Text style={styles.challengesBoundary}>{LOCAL_PERSONAL_CHALLENGE_LIMITATION} Clearing completed workout history can change or remove its derived progress; it does not remove the challenge definition.</Text>
                </View>
              </>}
            </View>}

            {tab === "plan" && selectedPlayerOutline && <PhoneWorkoutBuilder key={selectedPlayerOutline.id}
              outline={selectedPlayerOutline} busy={isStartingWorkout} onCancel={() => setSelectedPlayerOutline(null)}
              onStart={async (plan) => { await beginWorkout(plan); if (activeWorkoutRef.current !== null) setSelectedPlayerOutline(null); }} />}
            {tab === "plan" && <View style={styles.calendarSection}>
              <View style={styles.calendarHeading}>
                <View><Text style={styles.eyebrow}>YOUR WEEK, YOUR CHOICE</Text><Text style={styles.sectionTitle}>Training calendar</Text></View>
                <Text style={styles.localOnlyTag}>ON DEVICE</Text>
              </View>
              {isLoadingCalendar ? <View style={styles.calendarLoading}><ActivityIndicator color={COLORS.moss} /><Text style={styles.calendarLoadingText}>Opening local calendar…</Text></View> : calendarStorageError ? <View style={styles.calendarError}>
                <Text style={styles.calendarErrorTitle}>Calendar needs attention</Text>
                <Text style={styles.calendarErrorCopy}>{calendarStorageError}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Retry opening local training calendar" onPress={() => void refreshTrainingCalendar()} style={({ pressed }) => [styles.calendarRetryButton, pressed && styles.pressed]}><Text style={styles.calendarRetryText}>Try again</Text></Pressable>
              </View> : <>
                <View style={styles.calendarSummary}>
                  <View><Text style={styles.calendarSummaryLabel}>VERIFIED PLAN LINKS</Text><Text style={styles.calendarSummaryValue}>{calendarAdherence.dueIntentCount === 0 ? "Nothing due yet" : `${calendarAdherence.verifiedCompletedIntentCount}/${calendarAdherence.dueIntentCount} complete`}</Text></View>
                  <Text style={styles.calendarSummaryDetail}>{calendarAdherence.unverifiedCompletedIntentCount > 0 ? `${calendarAdherence.unverifiedCompletedIntentCount} retained link${calendarAdherence.unverifiedCompletedIntentCount === 1 ? "" : "s"} need history` : calendarAdherence.completionRate === null ? "Add a session when it helps." : "Only saved local workouts count."}</Text>
                </View>

                <View style={styles.calendarCreatePanel}>
                  <Text style={styles.calendarCreateTitle}>PLAN A SIMPLE SESSION</Text>
                  <Text style={styles.calendarCreateCopy}>This records an intention, not a generated prescription. Choose an activity and place it today or tomorrow.</Text>
                  <View style={styles.calendarActivityPicker}>
                    {(Object.keys(ACTIVITY_LABELS) as WorkoutActivityType[]).map((activityType) => <Pressable
                      key={activityType}
                      accessibilityRole="button"
                      accessibilityLabel={`Plan a ${ACTIVITY_LABELS[activityType].toLowerCase()} session`}
                      accessibilityState={{ selected: calendarDraftActivity === activityType, disabled: isSavingCalendar || isClearingHistory }}
                      disabled={isSavingCalendar || isClearingHistory}
                      onPress={() => setCalendarDraftActivity(activityType)}
                      style={({ pressed }) => [styles.calendarActivityButton, calendarDraftActivity === activityType && styles.calendarActivityButtonSelected, (pressed || isSavingCalendar) && styles.pressed]}
                    ><Text style={[styles.calendarActivityText, calendarDraftActivity === activityType && styles.calendarActivityTextSelected]}>{ACTIVITY_LABELS[activityType]}</Text></Pressable>)}
                  </View>
                  <View style={styles.calendarDateButtons}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Plan ${calendarEntryTitle(calendarDraftActivity)} for today`}
                      accessibilityState={{ disabled: isSavingCalendar || isClearingHistory, busy: isSavingCalendar }}
                      disabled={isSavingCalendar || isClearingHistory}
                      onPress={() => void addCalendarEntry(deviceCalendarDate())}
                      style={({ pressed }) => [styles.calendarDateButton, (pressed || isSavingCalendar || isClearingHistory) && styles.pressed]}
                    ><Text style={styles.calendarDateButtonText}>{isSavingCalendar ? "Saving…" : "Add today"}</Text></Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Plan ${calendarEntryTitle(calendarDraftActivity)} for tomorrow`}
                      accessibilityState={{ disabled: isSavingCalendar || isClearingHistory, busy: isSavingCalendar }}
                      disabled={isSavingCalendar || isClearingHistory}
                      onPress={() => void addCalendarEntry(addTrainingCalendarDays(deviceCalendarDate(), 1))}
                      style={({ pressed }) => [styles.calendarDateButton, styles.calendarTomorrowButton, (pressed || isSavingCalendar || isClearingHistory) && styles.pressed]}
                    ><Text style={styles.calendarTomorrowButtonText}>Add tomorrow</Text></Pressable>
                  </View>
                </View>

                <View style={styles.calendarAgenda}>
                  {calendarAgenda.map((day) => <View key={day.date} style={styles.calendarDay}>
                    <View style={styles.calendarDayHeading}><Text style={styles.calendarDayTitle}>{day.date === calendarToday ? "Today" : formatCalendarDate(day.date)}</Text><Text style={styles.calendarDayDate}>{day.date === calendarToday ? formatCalendarDate(day.date) : `${day.entries.length} ${day.entries.length === 1 ? "session" : "sessions"}`}</Text></View>
                    {day.entries.length === 0 ? <Text style={styles.calendarDayEmpty}>Open day</Text> : <View style={styles.calendarEntryList}>
                      {day.entries.map((entry) => {
                        const completedWorkoutStillLocal = entry.status !== "completed" || (entry.completedWorkoutId !== undefined && locallyAvailableCompletedWorkoutIds.has(entry.completedWorkoutId));
                        return <View key={entry.entryId} style={[styles.calendarEntry, entry.status === "completed" && styles.calendarEntryCompleted, entry.status === "completion_cleared" && styles.calendarEntryCleared, entry.status === "skipped" && styles.calendarEntrySkipped]}>
                          <View style={styles.calendarEntryHeading}>
                            <View style={styles.calendarEntryCopy}><Text style={styles.calendarEntryTitle}>{entry.title}</Text><Text style={styles.calendarEntryDetail}>{ACTIVITY_LABELS[entry.activityType]} · {calendarEntryStatusText(entry, completedWorkoutStillLocal)}</Text></View>
                            <Text style={[styles.calendarEntryStatus, entry.status === "completed" && styles.calendarEntryStatusCompleted, entry.status === "completion_cleared" && styles.calendarEntryStatusCleared, entry.status === "skipped" && styles.calendarEntryStatusSkipped]}>{calendarEntryStatusBadge(entry.status)}</Text>
                          </View>
                          {entry.status === "scheduled" && <View style={styles.calendarEntryActions}>
                            <Pressable accessibilityRole="button" accessibilityLabel={`Link a completed local workout to ${entry.title}`} disabled={isSavingCalendar || isClearingHistory} onPress={() => confirmLinkCalendarEntry(entry)} style={({ pressed }) => [styles.calendarEntryDoneButton, (pressed || isSavingCalendar || isClearingHistory) && styles.pressed]}><Text style={styles.calendarEntryDoneText}>Link workout</Text></Pressable>
                            <Pressable accessibilityRole="button" accessibilityLabel={`Move ${entry.title} to tomorrow`} disabled={isSavingCalendar || isClearingHistory} onPress={() => confirmMoveCalendarEntry(entry)} style={({ pressed }) => [styles.calendarEntryMinorButton, (pressed || isSavingCalendar || isClearingHistory) && styles.pressed]}><Text style={styles.calendarEntryMinorText}>Tomorrow</Text></Pressable>
                            <Pressable accessibilityRole="button" accessibilityLabel={`Mark ${entry.title} skipped`} disabled={isSavingCalendar || isClearingHistory} onPress={() => confirmSkipCalendarEntry(entry)} style={({ pressed }) => [styles.calendarEntryMinorButton, (pressed || isSavingCalendar || isClearingHistory) && styles.pressed]}><Text style={styles.calendarEntryMinorText}>Skip</Text></Pressable>
                          </View>}
                        </View>;
                      })}
                    </View>}
                  </View>)}
                </View>
                {calendarRescheduleAudit.length > 0 && <View style={styles.calendarAudit}>
                  <Text style={styles.calendarAuditLabel}>MOVED SESSION HISTORY</Text>
                  {calendarRescheduleAudit.map(({ entry, replacement }) => <View key={entry.entryId} style={styles.calendarAuditRow}>
                    <Text style={styles.calendarAuditTitle}>{entry.title}</Text>
                    <Text style={styles.calendarAuditDetail}>{formatCalendarDate(entry.scheduledFor)} → {replacement ? formatCalendarDate(replacement.scheduledFor) : "replacement unavailable"}</Text>
                  </View>)}
                </View>}
                <Text style={styles.calendarBoundary}>Plans stay on this phone. A plan is complete only after you explicitly link one completed local workout; it is not a readiness, injury-risk, or training prescription score. Removing that workout history leaves the plan but makes its link unavailable.</Text>
              </>}
            </View>}

            {tab === "plan" && <View style={styles.structuredTemplatesSection}>
              <View style={styles.structuredTemplatesHeading}>
                <View><Text style={styles.eyebrow}>MAKE THE SESSION YOURS</Text><Text style={styles.sectionTitle}>Saved sessions</Text></View>
                <Text style={styles.localOnlyTag}>ON DEVICE</Text>
              </View>
              {isLoadingStructuredTemplates ? <View style={styles.structuredTemplatesLoading}><ActivityIndicator color={COLORS.moss} /><Text style={styles.structuredTemplatesLoadingText}>Opening saved sessions…</Text></View> : structuredTemplateStorageError ? <View style={styles.structuredTemplatesError}>
                <Text style={styles.structuredTemplatesErrorTitle}>Saved sessions need attention</Text>
                <Text style={styles.structuredTemplatesErrorCopy}>{structuredTemplateStorageError}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Retry opening saved sessions" onPress={() => void refreshStructuredWorkoutTemplates()} style={({ pressed }) => [styles.structuredTemplatesRetryButton, pressed && styles.pressed]}><Text style={styles.structuredTemplatesRetryText}>Try again</Text></Pressable>
              </View> : <>
                <View style={styles.structuredTemplateCreatePanel}>
                  <Text style={styles.structuredTemplateCreateTitle}>SAVE A NEUTRAL OUTLINE</Text>
                  <Text style={styles.structuredTemplateCreateCopy}>Choose an activity and a manual stage layout. These are local planning outlines, not pace, effort, recovery, or performance prescriptions.</Text>
                  <View style={styles.structuredTemplateActivityPicker}>
                    {(Object.keys(ACTIVITY_LABELS) as WorkoutActivityType[]).map((activityType) => <Pressable
                      key={activityType}
                      accessibilityRole="button"
                      accessibilityLabel={`Choose ${ACTIVITY_LABELS[activityType].toLowerCase()} for a saved session outline`}
                      accessibilityState={{ selected: structuredTemplateDraftActivity === activityType, disabled: isSavingStructuredTemplate }}
                      disabled={isSavingStructuredTemplate}
                      onPress={() => setStructuredTemplateDraftActivity(activityType)}
                      style={({ pressed }) => [styles.structuredTemplateActivityButton, structuredTemplateDraftActivity === activityType && styles.structuredTemplateActivityButtonSelected, (pressed || isSavingStructuredTemplate) && styles.pressed]}
                    ><Text style={[styles.structuredTemplateActivityText, structuredTemplateDraftActivity === activityType && styles.structuredTemplateActivityTextSelected]}>{ACTIVITY_LABELS[activityType]}</Text></Pressable>)}
                  </View>
                  <View style={styles.structuredTemplateKindPicker}>
                    {STRUCTURED_TEMPLATE_OUTLINE_KINDS.map((outlineKind) => {
                      const templateId = `neuron-outline-${structuredTemplateDraftActivity}-${outlineKind}`;
                      const isSaved = structuredWorkoutTemplates.some((template) => template.id === templateId);
                      const isSelected = structuredTemplateDraftKind === outlineKind;
                      return <Pressable
                        key={outlineKind}
                        accessibilityRole="button"
                        accessibilityLabel={`${isSaved ? "Refresh" : "Save"} ${structuredOutlineLabel(outlineKind)} ${ACTIVITY_LABELS[structuredTemplateDraftActivity].toLowerCase()} outline`}
                        accessibilityState={{ selected: isSelected, disabled: isSavingStructuredTemplate, busy: isSavingStructuredTemplate }}
                        disabled={isSavingStructuredTemplate}
                        onPress={() => {
                          setStructuredTemplateDraftKind(outlineKind);
                          void saveStructuredTemplateOutline(outlineKind);
                        }}
                        style={({ pressed }) => [styles.structuredTemplateKindButton, isSelected && styles.structuredTemplateKindButtonSelected, (pressed || isSavingStructuredTemplate) && styles.pressed]}
                      ><Text style={[styles.structuredTemplateKindText, isSelected && styles.structuredTemplateKindTextSelected]}>{isSavingStructuredTemplate && isSelected ? "Saving…" : isSaved ? "Saved" : structuredOutlineLabel(outlineKind)}</Text></Pressable>;
                    })}
                  </View>
                </View>

                {structuredWorkoutTemplates.length === 0 ? <View style={styles.structuredTemplatesEmpty}>
                  <Text style={styles.structuredTemplatesEmptyTitle}>No saved session outlines</Text>
                  <Text style={styles.structuredTemplatesEmptyCopy}>Save one simple activity outline here, then schedule it into your local calendar when it is useful.</Text>
                </View> : <View style={styles.structuredTemplateList}>
                  {structuredWorkoutTemplates.map((template) => <View key={template.id} style={styles.structuredTemplateCard}>
                    <View style={styles.structuredTemplateCardHeading}>
                      <View style={styles.structuredTemplateCardCopy}><Text style={styles.structuredTemplateCardTitle}>{template.title}</Text><Text style={styles.structuredTemplateCardDetail}>{structuredOutlineDetail(template)}</Text></View>
                      <Pressable accessibilityRole="button" accessibilityLabel={`Remove saved session ${template.title}`} accessibilityState={{ disabled: isSavingStructuredTemplate }} disabled={isSavingStructuredTemplate} onPress={() => confirmRemoveStructuredTemplate(template)} style={({ pressed }) => [styles.structuredTemplateRemoveButton, (pressed || isSavingStructuredTemplate) && styles.pressed]}><Text style={styles.structuredTemplateRemoveText}>Remove</Text></Pressable>
                    </View>
                    <Text style={styles.structuredTemplateStages}>{template.stages.map((stage) => stage.title).join(" · ")}</Text>
                    {isNativeWorkoutPlayerAvailable() && <Pressable accessibilityRole="button" accessibilityLabel={`Set targets and start ${template.title}`} disabled={!!activeWorkout || isStartingWorkout || isClearingHistory} onPress={() => {
                      setSelectedPlayerOutline(template);
                      requestAnimationFrame(() => listRef.current?.scrollToOffset({ offset: 0, animated: true }));
                    }} style={[styles.structuredTemplateScheduleButton, { marginTop: 12 }, (!!activeWorkout || isStartingWorkout || isClearingHistory) && styles.pressed]}><Text style={styles.structuredTemplateScheduleText}>Set targets & start</Text></Pressable>}
                    <View style={styles.structuredTemplateActions}>
                      <Pressable accessibilityRole="button" accessibilityLabel={`Schedule ${template.title} for today`} accessibilityState={{ disabled: isSavingCalendar || isClearingHistory || isSavingStructuredTemplate, busy: isSavingCalendar }} disabled={isSavingCalendar || isClearingHistory || isSavingStructuredTemplate} onPress={() => void scheduleStructuredTemplate(template, deviceCalendarDate())} style={({ pressed }) => [styles.structuredTemplateScheduleButton, (pressed || isSavingCalendar || isClearingHistory || isSavingStructuredTemplate) && styles.pressed]}><Text style={styles.structuredTemplateScheduleText}>{isSavingCalendar ? "Saving…" : "Schedule today"}</Text></Pressable>
                      <Pressable accessibilityRole="button" accessibilityLabel={`Schedule ${template.title} for tomorrow`} accessibilityState={{ disabled: isSavingCalendar || isClearingHistory || isSavingStructuredTemplate, busy: isSavingCalendar }} disabled={isSavingCalendar || isClearingHistory || isSavingStructuredTemplate} onPress={() => void scheduleStructuredTemplate(template, addTrainingCalendarDays(deviceCalendarDate(), 1))} style={({ pressed }) => [styles.structuredTemplateTomorrowButton, (pressed || isSavingCalendar || isClearingHistory || isSavingStructuredTemplate) && styles.pressed]}><Text style={styles.structuredTemplateTomorrowText}>Tomorrow</Text></Pressable>
                    </View>
                  </View>)}
                </View>}
                <Text style={styles.structuredTemplatesBoundary}>Saving or scheduling stays separate from recording. Set targets & start creates a native execution copy after your review; completing its stages does not finish recording or link a calendar entry automatically. Referenced calendar outlines remain protected from deletion.</Text>
              </>}
            </View>}

            {tab === "settings" && <View style={styles.routePrivacySettingsSection}>
              <View style={styles.routePrivacySettingsHeading}>
                <View><Text style={styles.eyebrow}>SHARE ON YOUR TERMS</Text><Text style={styles.sectionTitle}>Route privacy</Text></View>
                <Text style={styles.localOnlyTag}>{activePrivacyZoneCount} ACTIVE</Text>
              </View>
              {isLoadingRoutePrivacyZones ? <View style={styles.routePrivacySettingsLoading}><ActivityIndicator color={COLORS.moss} /><Text style={styles.routePrivacySettingsLoadingText}>Opening local privacy zones…</Text></View> : routePrivacyStorageError ? <View style={styles.routePrivacySettingsError}>
                <Text style={styles.routePrivacySettingsErrorTitle}>Privacy zones need attention</Text>
                <Text style={styles.routePrivacySettingsErrorCopy}>{routePrivacyStorageError}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Retry opening route privacy zones" onPress={() => void refreshRoutePrivacyZones()} style={({ pressed }) => [styles.routePrivacySettingsRetryButton, pressed && styles.pressed]}><Text style={styles.routePrivacySettingsRetryText}>Try again</Text></Pressable>
              </View> : <>
                {routePrivacyZones.length === 0 ? <View style={styles.routePrivacySettingsEmpty}>
                  <Text style={styles.routePrivacySettingsEmptyTitle}>No saved privacy zones</Text>
                  <Text style={styles.routePrivacySettingsEmptyCopy}>Open a completed local workout and protect its recorded start or end before you share a GPX file.</Text>
                </View> : <View style={styles.routePrivacyZoneList}>
                  {routePrivacyZones.map((zone, index) => <View key={zone.id} style={[styles.routePrivacyZoneCard, zone.enabled === false && styles.routePrivacyZoneCardPaused]}>
                    <View style={styles.routePrivacyZoneCopy}><Text style={styles.routePrivacyZoneTitle}>Privacy zone {index + 1}</Text><Text style={styles.routePrivacyZoneDetail}>{Math.round(zone.radiusMeters)} m radius · {zone.enabled === false ? "paused" : "active for GPX shares"}</Text></View>
                    <View style={styles.routePrivacyZoneActions}>
                      <Pressable accessibilityRole="button" accessibilityLabel={`${zone.enabled === false ? "Enable" : "Pause"} privacy zone ${index + 1}`} accessibilityState={{ disabled: isSavingRoutePrivacyZone, busy: isSavingRoutePrivacyZone }} disabled={isSavingRoutePrivacyZone} onPress={() => confirmToggleRoutePrivacyZone(zone)} style={({ pressed }) => [styles.routePrivacyZoneMinorButton, (pressed || isSavingRoutePrivacyZone) && styles.pressed]}><Text style={styles.routePrivacyZoneMinorText}>{zone.enabled === false ? "Enable" : "Pause"}</Text></Pressable>
                      <Pressable accessibilityRole="button" accessibilityLabel={`Remove privacy zone ${index + 1}`} accessibilityState={{ disabled: isSavingRoutePrivacyZone, busy: isSavingRoutePrivacyZone }} disabled={isSavingRoutePrivacyZone} onPress={() => confirmRemoveRoutePrivacyZone(zone, index)} style={({ pressed }) => [styles.routePrivacyZoneRemoveButton, (pressed || isSavingRoutePrivacyZone) && styles.pressed]}><Text style={styles.routePrivacyZoneRemoveText}>Remove</Text></Pressable>
                    </View>
                  </View>)}
                </View>}
                <Text style={styles.routePrivacySettingsBoundary}>A zone removes matching points only from a future GPX export; it never edits the workout on this phone. A zone can reduce route disclosure but cannot guarantee anonymity after a file leaves the device.</Text>
              </>}
            </View>}

            {tab === "settings" && <WatchImportPanel />}

            {tab === "progress" && <View style={styles.analyticsSection}>
              <View style={styles.analyticsHeading}>
                <View><Text style={styles.eyebrow}>LOCAL TRAINING INTELLIGENCE</Text><Text style={styles.sectionTitle}>Your movement, here</Text></View>
                <Text style={styles.localOnlyTag}>ON DEVICE</Text>
              </View>
              <View style={styles.analyticsCard}>
                <Text style={styles.analyticsLabel}>LAST 7 DAYS</Text>
                <View style={styles.analyticsMetrics}>
                  <View style={styles.analyticsMetric}><Text style={styles.analyticsValue}>{formatDistance(localAnalytics.activity.sevenDays.distanceMeters)}</Text><Text style={styles.analyticsMetricLabel}>distance</Text></View>
                  <View style={styles.analyticsMetric}><Text style={styles.analyticsValue}>{formatActiveTime(localAnalytics.activity.sevenDays.movingSeconds)}</Text><Text style={styles.analyticsMetricLabel}>active time</Text></View>
                  <View style={styles.analyticsMetric}><Text style={styles.analyticsValue}>{localAnalytics.activity.sevenDays.activeDays}</Text><Text style={styles.analyticsMetricLabel}>active days</Text></View>
                </View>
                <View style={styles.loadRow}>
                  <View><Text style={styles.loadLabel}>{localAnalytics.trainingLoad.label}</Text><Text style={styles.loadDetail}>{localAnalytics.trainingLoad.sevenDays.estimatedSessionCount > 0 ? `${formatEffortPoints(localAnalytics.trainingLoad.sevenDays.estimatedEffortPoints)} from ${localAnalytics.trainingLoad.sevenDays.estimatedSessionCount} qualified GPS session${localAnalytics.trainingLoad.sevenDays.estimatedSessionCount === 1 ? "" : "s"}` : "Needs a completed 5+ min GPS session"}</Text></View>
                  <Text style={styles.loadMethod}>LOCAL</Text>
                </View>
                <View style={styles.reportedExertionRow}>
                  <View><Text style={styles.loadLabel}>{localAnalytics.reportedExertion.label}</Text><Text style={styles.loadDetail}>{localAnalytics.reportedExertion.sevenDays.averageRating === null ? "No optional post-workout rating yet" : `${localAnalytics.reportedExertion.sevenDays.averageRating.toFixed(1)}/10 across ${localAnalytics.reportedExertion.sevenDays.ratedSessionCount} rated session${localAnalytics.reportedExertion.sevenDays.ratedSessionCount === 1 ? "" : "s"}`}</Text></View>
                  <Text style={styles.reportedExertionTag}>OPTIONAL</Text>
                </View>
              </View>

              <View style={styles.coachCard}>
                <Text style={styles.coachEyebrow}>NEURON COACH · LOCAL RULES</Text>
                <Text style={styles.coachTitle}>{localAnalytics.coachSuggestion.title}</Text>
                <Text style={styles.coachCopy}>{localAnalytics.coachSuggestion.recommendation}</Text>
                <Text style={styles.coachRationale}>{localAnalytics.coachSuggestion.rationale}</Text>
                <Text style={styles.coachSafety}>{localAnalytics.coachSuggestion.safetyNote}</Text>
              </View>

              <View style={styles.localSignalRow}>
                <View style={styles.localSignal}><Text style={styles.localSignalValue}>{localAnalytics.consistency.currentStreakDays}</Text><Text style={styles.localSignalLabel}>day streak</Text></View>
                <View style={styles.localSignal}><Text style={styles.localSignalValue}>{featuredPersonalBests.fastestQualifiedPace ? formatPace(1_000, featuredPersonalBests.fastestQualifiedPace.paceSecondsPerKilometre) : "—"}</Text><Text style={styles.localSignalLabel}>qualified {activityNoun(featuredAnalyticsActivity)} pace</Text></View>
                <View style={styles.localSignal}><Text style={styles.localSignalValue}>{featuredPersonalBests.longestDistance ? formatDistance(featuredPersonalBests.longestDistance.distanceMeters) : "—"}</Text><Text style={styles.localSignalLabel}>longest {activityNoun(featuredAnalyticsActivity)}</Text></View>
              </View>
              <Text style={styles.sensorBoundary}>HRV, sleep, readiness, VO₂ and recovery remain unavailable until compatible, user-approved sensor data and validated models are present.</Text>
            </View>}

            {(tab === "today" || tab === "history") && <View style={styles.sectionHead}>
              <View><Text style={styles.sectionTitle}>{tab === "today" ? "Latest activity" : "Your sessions"}</Text><Text style={styles.sessionCount}>{workouts.filter((workout) => workout.status === "completed").length} saved on this phone</Text></View>
              {tab === "today" && <Pressable accessibilityRole="button" accessibilityLabel="View all saved activities" onPress={() => navigateTo("history")} style={styles.inlineLink}><Text style={styles.inlineLinkText}>View all →</Text></Pressable>}
            </View>}
          </>
        }
        ListEmptyComponent={tab === "today" || tab === "history" ? <View style={styles.empty}><Text style={styles.emptySymbol}>↗</Text><Text style={styles.emptyTitle}>Your first route starts here.</Text><Text style={styles.emptyCopy}>Finish a session to see its route, stats and your own reflections here.</Text>{tab === "history" && <Pressable accessibilityRole="button" onPress={() => navigateTo("today")} style={styles.emptyAction}><Text style={styles.emptyActionText}>Start a session →</Text></Pressable>}</View> : null}
        renderItem={({ item }) => {
          const isSelected = selectedWorkoutId === item.workoutId;
          return <View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${isSelected ? "Hide" : "Show"} local details for ${relativeDate(item.startedAt)} ${activityNoun(item.activityType)}`}
              accessibilityHint={isSelected ? "Hides the on-device session detail" : "Shows local route and GPS split detail without a server"}
              accessibilityState={{ expanded: isSelected, busy: isSelected && isLoadingWorkoutDetail }}
              onPress={() => toggleWorkoutDetail(item.workoutId)}
              style={({ pressed }) => [styles.workoutCard, pressed && styles.pressed]}
            >
              <View style={styles.cardIcon}><Text style={styles.cardIconLabel}>{ACTIVITY_LABELS[item.activityType].toUpperCase()}</Text></View>
              <View style={styles.cardCopy}>
                <Text style={styles.cardTitle}>{relativeDate(item.startedAt)} {activityNoun(item.activityType)}</Text>
                <Text style={styles.cardDetail}>{formatDuration(item.movingSeconds)} active · {formatPace(item.distanceMeters, item.movingSeconds)}</Text>
                <Text style={styles.routeSketchLabel}>{isSelected ? isLoadingWorkoutDetail ? "opening local route…" : "local detail open" : "tap for local route detail"}</Text>
              </View>
              <View style={styles.cardValue}>
                <Text style={styles.cardDistance}>{formatDistance(item.distanceMeters)}</Text>
                <Text style={styles.pending}>ON DEVICE</Text>
              </View>
            </Pressable>
            {isSelected && isLoadingWorkoutDetail && <View style={styles.detailState}><ActivityIndicator color={COLORS.moss} /><Text style={styles.detailStateText}>Opening this route from local storage…</Text></View>}
            {isSelected && workoutDetailError && <View style={styles.detailState}><Text style={styles.detailErrorTitle}>Local detail unavailable</Text><Text style={styles.detailStateText}>{workoutDetailError}</Text><Pressable accessibilityRole="button" onPress={closeSelectedWorkoutDetail} style={styles.hideDetailButton}><Text style={styles.hideDetailText}>Close</Text></Pressable></View>}
            {isSelected && selectedWorkout?.workoutId === item.workoutId && <LocalWorkoutDetail
              workout={selectedWorkout}
              onHide={closeSelectedWorkoutDetail}
              onSetPerceivedExertion={(rating) => void savePerceivedExertion(item.workoutId, rating)}
              isSavingPerceivedExertion={isSavingPerceivedExertion}
              activityTags={activityTags}
              activityTagDraft={activityTagDraft}
              onActivityTagDraftChange={setActivityTagDraft}
              onAddActivityTag={addActivityTagToSelectedWorkout}
              onRemoveActivityTag={removeActivityTagFromSelectedWorkout}
              onClearActivityTags={confirmClearActivityTags}
              onRetryActivityTags={retryActivityTags}
              isLoadingActivityTags={isLoadingActivityTags}
              isSavingActivityTags={isSavingActivityTags}
              isClearingHistory={isClearingHistory}
              activityTagStorageError={activityTagStorageError}
              onShareGpx={confirmShareGpx}
              isSharingGpx={isSharingGpx}
              onProtectRouteEndpoint={confirmCreateRoutePrivacyZone}
              isSavingRoutePrivacyZone={isSavingRoutePrivacyZone}
              activeRoutePrivacyZoneCount={activePrivacyZoneCount}
            />}
            {isSelected && selectedWorkout?.workoutId === item.workoutId && selectedWorkout.trackingMode === "native" && isNativeWorkoutPlayerAvailable() && <PhoneWorkoutPlayerPanel sessionId={item.workoutId} live={false} />}
          </View>;
        }}
        ListFooterComponent={tab === "settings" ? <>
          <View style={styles.localDataControl}>
            <View style={styles.localDataCopy}><Text style={styles.localDataLabel}>PHONE GPS HISTORY</Text><Text style={styles.localDataText}>Remove completed GPS workouts recorded on this phone. Their matching native safety buffers are cleared first; active recordings are preserved. Imported watch copies have their own delete controls above.</Text></View>
            <Pressable accessibilityRole="button" accessibilityLabel="Clear completed local workout history" disabled={isClearingHistory} onPress={confirmClearCompletedHistory} style={({ pressed }) => [styles.clearHistoryButton, (pressed || isClearingHistory) && styles.pressed]}><Text style={styles.clearHistoryText}>{isClearingHistory ? "Clearing…" : "Clear history"}</Text></Pressable>
          </View>
          <Text style={styles.footer}>Neuron works offline. Watch JSON archives can be imported explicitly; automatic phone–watch synchronization is not enabled.</Text>
        </> : null}
      />
      {showStatusMessage && <View style={styles.statusBanner}>
        <Text accessibilityLiveRegion="polite" style={styles.statusBannerText}>{syncMessage}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss status message" onPress={() => setShowStatusMessage(false)} style={styles.statusDismiss}><Text style={styles.statusDismissText}>×</Text></Pressable>
      </View>}
      <View accessibilityRole="tablist" style={styles.tabBar}>
        {APP_TABS.map((item) => <Pressable key={item.id} accessibilityRole="tab" accessibilityLabel={item.label} accessibilityState={{ selected: tab === item.id }} onPress={() => navigateTo(item.id)} style={({ pressed }) => [styles.tabItem, pressed && styles.pressed]}>
          <View style={[styles.tabIcon, tab === item.id && styles.tabIconSelected]}><Text style={[styles.tabSymbol, tab === item.id && styles.tabSymbolSelected]}>{item.symbol}</Text></View>
          <Text style={[styles.tabLabel, tab === item.id && styles.tabLabelSelected]}>{item.label}</Text>
        </Pressable>)}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  topBar: { minHeight: 68, paddingHorizontal: 20, paddingTop: Platform.OS === "android" ? (NativeStatusBar.currentHeight ?? 24) + 8 : 8, paddingBottom: 8, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  brandLockup: { flexDirection: "row", alignItems: "center" },
  statusBanner: { marginHorizontal: 12, marginBottom: 8, paddingLeft: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: "#E5EDE4", borderWidth: 1, borderColor: "#C7D9CF", flexDirection: "row", alignItems: "center" },
  statusBannerText: { flex: 1, color: COLORS.ink, fontSize: 12, lineHeight: 18 },
  statusDismiss: { width: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
  statusDismissText: { color: COLORS.moss, fontSize: 24 },
  devicePill: { minHeight: 44, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", borderRadius: 24, backgroundColor: "#E7EDE6" },
  devicePillText: { color: COLORS.moss, fontSize: 12, fontWeight: "700" },
  tabBar: { flexDirection: "row", backgroundColor: "#FFFFFF", borderTopWidth: 1, borderTopColor: COLORS.line, paddingHorizontal: 8, paddingTop: 8, paddingBottom: Platform.OS === "android" ? 24 : 8 },
  tabItem: { flex: 1, minHeight: 58, alignItems: "center", justifyContent: "center", gap: 4 },
  tabIcon: { width: 46, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  tabIconSelected: { backgroundColor: COLORS.lime },
  tabSymbol: { color: COLORS.muted, fontSize: 25, lineHeight: 29, fontWeight: "600" },
  tabSymbolSelected: { color: COLORS.ink },
  tabLabel: { color: COLORS.muted, fontSize: 11, fontWeight: "600" },
  tabLabelSelected: { color: COLORS.ink, fontWeight: "800" },
  liveBanner: { marginHorizontal: 20, marginTop: 8, padding: 14, minHeight: 52, borderRadius: 16, backgroundColor: COLORS.ink, flexDirection: "row", alignItems: "center", gap: 12 },
  liveBannerText: { color: "#FFFFFF", fontSize: 13, fontWeight: "700", flex: 1 },
  liveBannerAction: { color: COLORS.lime, fontSize: 13, fontWeight: "800" },
  liveMetricRow: { flexDirection: "row", gap: 18, marginTop: 18 },
  liveMetric: { flex: 1 },
  liveMetricValue: { color: "#FFFFFF", fontSize: 23, fontWeight: "800", fontVariant: ["tabular-nums"] },
  liveMetricLabel: { color: "#B7CEC4", fontSize: 12, marginTop: 4 },
  weekOverview: { paddingVertical: 18, marginTop: 12 },
  overviewHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  overviewTitle: { color: COLORS.ink, fontSize: 16, fontWeight: "800", flexShrink: 1 },
  inlineLink: { minHeight: 44, justifyContent: "center", paddingHorizontal: 4 },
  inlineLinkText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" },
  overviewMetrics: { flexDirection: "row", marginTop: 8, gap: 12 },
  overviewMetric: { flex: 1 },
  overviewValue: { color: COLORS.ink, fontSize: 23, fontWeight: "800", letterSpacing: -.6 },
  overviewLabel: { color: COLORS.muted, fontSize: 12, marginTop: 5 },
  shortcutRow: { flexDirection: "row", gap: 12, marginTop: 4 },
  shortcutCard: { flex: 1, minHeight: 142, padding: 16, borderRadius: 22, backgroundColor: "#E5EDE4" },
  shortcutCardAccent: { backgroundColor: "#EBEDCF" },
  shortcutSymbol: { color: COLORS.moss, fontSize: 27, lineHeight: 32 },
  shortcutTitle: { color: COLORS.ink, fontSize: 15, fontWeight: "800", marginTop: 8 },
  shortcutCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 5 },
  emptyAction: { minHeight: 48, marginTop: 16, paddingHorizontal: 18, borderRadius: 16, backgroundColor: COLORS.ink, alignItems: "center", justifyContent: "center" },
  emptyActionText: { color: COLORS.lime, fontSize: 14, fontWeight: "800" },

  gpxExportPanel: { marginTop: 16, padding: 16, borderRadius: 16, borderWidth: 1, borderColor: "#D7E2DE", backgroundColor: "#FFFDF5", gap: 16 }, gpxExportCopy: { width: "100%" }, gpxExportTitle: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .7 }, gpxExportText: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 5 }, gpxExportButton: { alignSelf: "flex-start", minHeight: 48, paddingHorizontal: 18, alignItems: "center", justifyContent: "center", borderRadius: 16, backgroundColor: COLORS.ink }, gpxExportButtonText: { color: COLORS.lime, fontSize: 12, fontWeight: "800" },
  routePrivacyPanel: { marginTop: 10, padding: 13, borderRadius: 12, borderWidth: 1, borderColor: "#D7E2DE", backgroundColor: "#FFFFFF" }, routePrivacyCopy: { flex: 1 }, routePrivacyTitle: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .7 }, routePrivacyText: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 5 }, routePrivacyActions: { flexDirection: "row", gap: 7, marginTop: 11 }, routePrivacyButton: { flex: 1, minHeight: 48, alignItems: "center", justifyContent: "center", borderRadius: 16, backgroundColor: "#E1EFE9", borderWidth: 1, borderColor: "#BFD6CF" }, routePrivacyButtonText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" },
  safeArea: { flex: 1, backgroundColor: COLORS.paper }, loading: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.paper }, content: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 28 },
  nav: { height: 44, alignItems: "center", flexDirection: "row", marginBottom: 49 }, mark: { width: 30, height: 30, borderRadius: 10, backgroundColor: COLORS.ink, alignItems: "center", justifyContent: "center" }, markText: { color: COLORS.lime, fontSize: 23, fontWeight: "800", marginTop: -3 }, brand: { marginLeft: 8, color: COLORS.ink, fontSize: 25, fontWeight: "800", letterSpacing: -1.2 }, profile: { marginLeft: "auto", width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.teal }, profileText: { fontWeight: "800", fontSize: 12, color: COLORS.ink },
  eyebrow: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: 1.3, marginBottom: 10 }, title: { color: COLORS.ink, fontSize: 36, lineHeight: 40, letterSpacing: -1.5, fontWeight: "800", maxWidth: 340 }, serif: { fontFamily: Platform.select({ ios: "Georgia", android: "serif" }), fontStyle: "italic", fontWeight: "400" }, subtitle: { color: COLORS.muted, fontSize: 14, lineHeight: 21, marginTop: 10, marginBottom: 24 }, storageWarning: { marginBottom: 18, padding: 13, borderRadius: 12, backgroundColor: "#FFF4EB", borderWidth: 1, borderColor: "#E8BCA9" }, storageWarningTitle: { color: "#A14C35", fontSize: 12, fontWeight: "800", letterSpacing: .8 }, storageWarningText: { color: "#805144", fontSize: 12, lineHeight: 18, marginTop: 6 },
  activityPicker: { flexDirection: "row", gap: 6, marginBottom: 12, padding: 4, borderRadius: 18, backgroundColor: "#E9EEEA" }, activityChip: { flex: 1, minHeight: 48, borderRadius: 14, alignItems: "center", justifyContent: "center" }, activityChipSelected: { backgroundColor: COLORS.ink }, activityChipText: { color: COLORS.muted, fontSize: 14, fontWeight: "700" }, activityChipTextSelected: { color: COLORS.lime },
  startPanel: { padding: 24, borderRadius: 26, backgroundColor: COLORS.ink, gap: 24 }, recordingPanel: { padding: 24, borderRadius: 26, backgroundColor: COLORS.ink, gap: 24 }, panelCopy: { width: "100%" }, panelLabel: { color: COLORS.lime, fontSize: 11, fontWeight: "800", letterSpacing: 1.3 }, panelTitle: { color: "#FFFFFF", fontSize: 42, letterSpacing: -1.5, fontWeight: "800", marginTop: 10, fontVariant: ["tabular-nums"] }, panelDetail: { color: "#C6D9D1", fontSize: 14, lineHeight: 21, marginTop: 6 }, elapsedDetail: { color: "#A3BEB3", fontSize: 12, marginTop: 14 }, onDarkLabel: { color: COLORS.lime }, onDarkTitle: { color: "white" }, onDarkDetail: { color: "#B7CBC4" }, startButton: { minHeight: 56, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.lime, paddingHorizontal: 18 }, startButtonText: { color: COLORS.ink, fontSize: 17, fontWeight: "800" }, recordingActions: { flexDirection: "row", gap: 12 }, pauseButton: { flex: 1, minHeight: 54, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.lime }, pauseButtonText: { color: COLORS.ink, fontSize: 16, fontWeight: "800" }, finishButton: { flex: 1, minHeight: 54, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: "#35524B" }, finishButtonText: { color: "#FFFFFF", fontSize: 16, fontWeight: "800" },
  syncRow: { marginTop: 16, padding: 16, borderRadius: 11, borderWidth: 1, borderColor: COLORS.line, flexDirection: "row", alignItems: "center" }, pressed: { opacity: 0.72 }, syncDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.moss, marginRight: 10 }, syncCopy: { flex: 1 }, syncTitle: { color: COLORS.ink, fontSize: 12, fontWeight: "800" }, syncDetail: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 3, maxWidth: 270 }, arrow: { color: COLORS.orange, fontSize: 24, marginLeft: 7 },
  goalsSection: { marginTop: 24 }, goalsHeading: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", marginBottom: 16 }, goalsLoading: { minHeight: 84, borderRadius: 15, borderWidth: 1, borderColor: COLORS.line, backgroundColor: "#F1F5F2", alignItems: "center", justifyContent: "center", gap: 9 }, goalsLoadingText: { color: COLORS.muted, fontSize: 12 }, goalError: { padding: 16, borderRadius: 15, borderWidth: 1, borderColor: "#E8BCA9", backgroundColor: "#FFF4EB" }, goalErrorTitle: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, goalErrorCopy: { color: "#805144", fontSize: 12, lineHeight: 18, marginTop: 6 }, goalRetryButton: { alignSelf: "flex-start", minHeight: 48, paddingHorizontal: 11, borderRadius: 16, justifyContent: "center", borderWidth: 1, borderColor: "#D9A596", backgroundColor: "#FFFFFF", marginTop: 11 }, goalRetryText: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, goalList: { gap: 10 }, goalCard: { borderRadius: 15, padding: 16, backgroundColor: "#E1EFE9" }, goalCardHeading: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" }, goalCardCopy: { flex: 1, paddingRight: 10 }, goalCardTitle: { color: COLORS.ink, fontSize: 15, fontWeight: "800", letterSpacing: -.35 }, goalCardMetric: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .65, marginTop: 4, textTransform: "uppercase" }, goalRemoveButton: { minHeight: 48, paddingHorizontal: 9, alignItems: "center", justifyContent: "center", borderRadius: 14, borderWidth: 1, borderColor: "#BFD6CF", backgroundColor: "#F8FCF9" }, goalRemoveText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, goalValues: { flexDirection: "row", alignItems: "baseline", marginTop: 15 }, goalCompleted: { color: COLORS.ink, fontSize: 25, fontWeight: "800", letterSpacing: -1 }, goalTarget: { color: COLORS.muted, fontSize: 13, fontWeight: "700" }, goalProgressTrack: { height: 7, borderRadius: 4, overflow: "hidden", backgroundColor: "#C5DCD3", marginTop: 11 }, goalProgressFill: { height: "100%", minWidth: 0, borderRadius: 4, backgroundColor: COLORS.moss }, goalStatusRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 9 }, goalStatus: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, goalPercent: { color: COLORS.muted, fontSize: 12, fontWeight: "800" }, goalEmpty: { padding: 17, borderRadius: 15, borderWidth: 1, borderColor: COLORS.line, backgroundColor: "#F1F5F2" }, goalEmptyTitle: { color: COLORS.ink, fontSize: 15, fontWeight: "800" }, goalEmptyCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 6, maxWidth: 300 }, goalCreatePanel: { marginTop: 10, padding: 15, borderRadius: 15, borderWidth: 1, borderColor: "#D9E4DF", backgroundColor: "#FFFFFF" }, goalCreateTitle: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .9 }, goalCreateCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 7 }, goalPresetRow: { flexDirection: "row", gap: 7, marginTop: 12 }, goalPresetButton: { flex: 1, minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: "#C7DDD5", backgroundColor: "#F8FCF9", alignItems: "center", justifyContent: "center", paddingHorizontal: 5 }, goalPresetButtonSaved: { borderColor: COLORS.moss, backgroundColor: COLORS.ink }, goalPresetText: { color: COLORS.moss, fontSize: 12, fontWeight: "800", textAlign: "center" }, goalPresetTextSaved: { color: COLORS.lime }, goalsBoundary: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 10, paddingHorizontal: 3 }, challengesSection: { marginTop: 31 }, challengesHeading: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", marginBottom: 16 }, challengeEmpty: { padding: 17, borderRadius: 15, borderWidth: 1, borderColor: "#D9E4DF", backgroundColor: "#FFFDF5" }, challengeEmptyTitle: { color: COLORS.ink, fontSize: 15, fontWeight: "800" }, challengeEmptyCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 6, maxWidth: 300 }, challengeCreatePanel: { marginTop: 10, padding: 15, borderRadius: 15, borderWidth: 1, borderColor: "#D9E4DF", backgroundColor: "#FFFFFF" }, challengeCreateTitle: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .9 }, challengeCreateCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 7 }, challengePresetGrid: { flexDirection: "row", flexWrap: "wrap", gap: 7, marginTop: 12 }, challengePresetButton: { flexBasis: "47%", flexGrow: 1, minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: "#C7DDD5", backgroundColor: "#FFFDF5", alignItems: "center", justifyContent: "center", paddingHorizontal: 6 }, challengePresetButtonSaved: { borderColor: COLORS.moss, backgroundColor: COLORS.ink }, challengePresetText: { color: COLORS.moss, fontSize: 12, fontWeight: "800", textAlign: "center" }, challengePresetTextSaved: { color: COLORS.lime }, challengesBoundary: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 10, paddingHorizontal: 3 },
  calendarSection: { marginTop: 24 }, calendarHeading: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", marginBottom: 16 }, calendarLoading: { minHeight: 84, borderRadius: 15, borderWidth: 1, borderColor: COLORS.line, backgroundColor: "#F1F5F2", alignItems: "center", justifyContent: "center", gap: 9 }, calendarLoadingText: { color: COLORS.muted, fontSize: 12 }, calendarError: { padding: 16, borderRadius: 15, borderWidth: 1, borderColor: "#E8BCA9", backgroundColor: "#FFF4EB" }, calendarErrorTitle: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, calendarErrorCopy: { color: "#805144", fontSize: 12, lineHeight: 18, marginTop: 6 }, calendarRetryButton: { alignSelf: "flex-start", minHeight: 48, paddingHorizontal: 11, borderRadius: 16, justifyContent: "center", borderWidth: 1, borderColor: "#D9A596", backgroundColor: "#FFFFFF", marginTop: 11 }, calendarRetryText: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, calendarSummary: { borderRadius: 15, padding: 16, backgroundColor: "#E1EFE9", flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between" }, calendarSummaryLabel: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .8 }, calendarSummaryValue: { color: COLORS.ink, fontSize: 17, fontWeight: "800", letterSpacing: -.45, marginTop: 7 }, calendarSummaryDetail: { color: COLORS.muted, fontSize: 12, fontWeight: "800", paddingLeft: 12, textAlign: "right", maxWidth: 112 }, calendarCreatePanel: { marginTop: 10, padding: 15, borderRadius: 15, borderWidth: 1, borderColor: "#D9E4DF", backgroundColor: "#FFFFFF" }, calendarCreateTitle: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .9 }, calendarCreateCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 7 }, calendarActivityPicker: { flexDirection: "row", gap: 7, marginTop: 12 }, calendarActivityButton: { flex: 1, minHeight: 48, borderRadius: 9, borderWidth: 1, borderColor: "#C7DDD5", backgroundColor: "#F8FCF9", alignItems: "center", justifyContent: "center" }, calendarActivityButtonSelected: { borderColor: COLORS.moss, backgroundColor: COLORS.ink }, calendarActivityText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, calendarActivityTextSelected: { color: COLORS.lime }, calendarDateButtons: { flexDirection: "row", gap: 8, marginTop: 10 }, calendarDateButton: { flex: 1, minHeight: 48, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.moss }, calendarTomorrowButton: { backgroundColor: "#E1EFE9", borderWidth: 1, borderColor: "#BFD6CF" }, calendarDateButtonText: { color: "#FFFFFF", fontSize: 12, fontWeight: "800" }, calendarTomorrowButtonText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, calendarAgenda: { marginTop: 11, borderWidth: 1, borderColor: COLORS.line, borderRadius: 15, overflow: "hidden", backgroundColor: "#FFFFFF" }, calendarAudit: { marginTop: 10, padding: 13, borderRadius: 13, borderWidth: 1, borderColor: "#D9E4DF", backgroundColor: "#F8FCF9" }, calendarAuditLabel: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .75 }, calendarAuditRow: { marginTop: 9 }, calendarAuditTitle: { color: COLORS.ink, fontSize: 12, fontWeight: "800" }, calendarAuditDetail: { color: COLORS.muted, fontSize: 12, marginTop: 3 }, calendarDay: { paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: "#E5ECE8" }, calendarDayHeading: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" }, calendarDayTitle: { color: COLORS.ink, fontSize: 12, fontWeight: "800" }, calendarDayDate: { color: COLORS.muted, fontSize: 12 }, calendarDayEmpty: { color: "#92A6A0", fontSize: 12, marginTop: 7 }, calendarEntryList: { gap: 8, marginTop: 9 }, calendarEntry: { padding: 11, borderRadius: 11, backgroundColor: "#F1F5F2", borderWidth: 1, borderColor: "#DDE8E3" }, calendarEntryCompleted: { backgroundColor: "#E1EFE9", borderColor: "#C5DCD3" }, calendarEntryCleared: { backgroundColor: "#F4F6F5", borderColor: "#D9E4DF" }, calendarEntrySkipped: { backgroundColor: "#FFF7F4", borderColor: "#F0D5CA" }, calendarEntryHeading: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" }, calendarEntryCopy: { flex: 1, paddingRight: 8 }, calendarEntryTitle: { color: COLORS.ink, fontSize: 12, fontWeight: "800" }, calendarEntryDetail: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 3 }, calendarEntryStatus: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .5, paddingTop: 1 }, calendarEntryStatusCompleted: { color: "#1C715B" }, calendarEntryStatusCleared: { color: "#71827C" }, calendarEntryStatusSkipped: { color: "#A14C35" }, calendarEntryActions: { flexDirection: "row", gap: 6, marginTop: 10 }, calendarEntryDoneButton: { minHeight: 48, paddingHorizontal: 9, borderRadius: 14, justifyContent: "center", backgroundColor: COLORS.ink }, calendarEntryDoneText: { color: COLORS.lime, fontSize: 12, fontWeight: "800" }, calendarEntryMinorButton: { minHeight: 48, paddingHorizontal: 8, borderRadius: 14, justifyContent: "center", borderWidth: 1, borderColor: "#BFD6CF", backgroundColor: "#FFFFFF" }, calendarEntryMinorText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, calendarBoundary: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 10, paddingHorizontal: 3 },
  structuredTemplatesSection: { marginTop: 24 }, structuredTemplatesHeading: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", marginBottom: 16 }, structuredTemplatesLoading: { minHeight: 84, borderRadius: 15, borderWidth: 1, borderColor: COLORS.line, backgroundColor: "#F1F5F2", alignItems: "center", justifyContent: "center", gap: 9 }, structuredTemplatesLoadingText: { color: COLORS.muted, fontSize: 12 }, structuredTemplatesError: { padding: 16, borderRadius: 15, borderWidth: 1, borderColor: "#E8BCA9", backgroundColor: "#FFF4EB" }, structuredTemplatesErrorTitle: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, structuredTemplatesErrorCopy: { color: "#805144", fontSize: 12, lineHeight: 18, marginTop: 6 }, structuredTemplatesRetryButton: { alignSelf: "flex-start", minHeight: 48, paddingHorizontal: 11, borderRadius: 16, justifyContent: "center", borderWidth: 1, borderColor: "#D9A596", backgroundColor: "#FFFFFF", marginTop: 11 }, structuredTemplatesRetryText: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, structuredTemplateCreatePanel: { padding: 15, borderRadius: 15, borderWidth: 1, borderColor: "#D9E4DF", backgroundColor: "#FFFFFF" }, structuredTemplateCreateTitle: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .9 }, structuredTemplateCreateCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 7 }, structuredTemplateActivityPicker: { flexDirection: "row", gap: 7, marginTop: 12 }, structuredTemplateActivityButton: { flex: 1, minHeight: 48, borderRadius: 9, borderWidth: 1, borderColor: "#C7DDD5", backgroundColor: "#F8FCF9", alignItems: "center", justifyContent: "center" }, structuredTemplateActivityButtonSelected: { borderColor: COLORS.moss, backgroundColor: COLORS.ink }, structuredTemplateActivityText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, structuredTemplateActivityTextSelected: { color: COLORS.lime }, structuredTemplateKindPicker: { flexDirection: "row", gap: 8, marginTop: 10 }, structuredTemplateKindButton: { flex: 1, minHeight: 48, borderRadius: 10, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#BFD6CF", backgroundColor: "#E1EFE9", paddingHorizontal: 6 }, structuredTemplateKindButtonSelected: { backgroundColor: COLORS.moss, borderColor: COLORS.moss }, structuredTemplateKindText: { color: COLORS.moss, fontSize: 12, fontWeight: "800", textAlign: "center" }, structuredTemplateKindTextSelected: { color: "#FFFFFF" }, structuredTemplatesEmpty: { marginTop: 10, padding: 17, borderRadius: 15, borderWidth: 1, borderColor: COLORS.line, backgroundColor: "#F1F5F2" }, structuredTemplatesEmptyTitle: { color: COLORS.ink, fontSize: 15, fontWeight: "800" }, structuredTemplatesEmptyCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 6, maxWidth: 300 }, structuredTemplateList: { marginTop: 10, gap: 9 }, structuredTemplateCard: { borderRadius: 15, padding: 14, borderWidth: 1, borderColor: "#C5DCD3", backgroundColor: "#E1EFE9" }, structuredTemplateCardHeading: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 9 }, structuredTemplateCardCopy: { flex: 1 }, structuredTemplateCardTitle: { color: COLORS.ink, fontSize: 12, fontWeight: "800" }, structuredTemplateCardDetail: { color: COLORS.muted, fontSize: 12, marginTop: 4 }, structuredTemplateRemoveButton: { minHeight: 48, paddingHorizontal: 9, borderRadius: 14, justifyContent: "center", borderWidth: 1, borderColor: "#D9A596", backgroundColor: "#FFF7F4" }, structuredTemplateRemoveText: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, structuredTemplateStages: { color: COLORS.moss, fontSize: 12, lineHeight: 18, marginTop: 10 }, structuredTemplateActions: { flexDirection: "row", gap: 7, marginTop: 12 }, structuredTemplateScheduleButton: { flex: 1, minHeight: 48, paddingHorizontal: 8, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.ink }, structuredTemplateScheduleText: { color: COLORS.lime, fontSize: 12, fontWeight: "800", textAlign: "center" }, structuredTemplateTomorrowButton: { flex: 1, minHeight: 48, paddingHorizontal: 8, borderRadius: 16, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#BFD6CF", backgroundColor: "#FFFFFF" }, structuredTemplateTomorrowText: { color: COLORS.moss, fontSize: 12, fontWeight: "800", textAlign: "center" }, structuredTemplatesBoundary: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 10, paddingHorizontal: 3 },
  routePrivacySettingsSection: { marginTop: 24 }, routePrivacySettingsHeading: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", marginBottom: 16 }, routePrivacySettingsLoading: { minHeight: 84, borderRadius: 15, borderWidth: 1, borderColor: COLORS.line, backgroundColor: "#F1F5F2", alignItems: "center", justifyContent: "center", gap: 9 }, routePrivacySettingsLoadingText: { color: COLORS.muted, fontSize: 12 }, routePrivacySettingsError: { padding: 16, borderRadius: 15, borderWidth: 1, borderColor: "#E8BCA9", backgroundColor: "#FFF4EB" }, routePrivacySettingsErrorTitle: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, routePrivacySettingsErrorCopy: { color: "#805144", fontSize: 12, lineHeight: 18, marginTop: 6 }, routePrivacySettingsRetryButton: { alignSelf: "flex-start", minHeight: 48, paddingHorizontal: 11, borderRadius: 16, justifyContent: "center", borderWidth: 1, borderColor: "#D9A596", backgroundColor: "#FFFFFF", marginTop: 11 }, routePrivacySettingsRetryText: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, routePrivacySettingsEmpty: { padding: 17, borderRadius: 15, borderWidth: 1, borderColor: COLORS.line, backgroundColor: "#F1F5F2" }, routePrivacySettingsEmptyTitle: { color: COLORS.ink, fontSize: 15, fontWeight: "800" }, routePrivacySettingsEmptyCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 6, maxWidth: 300 }, routePrivacyZoneList: { gap: 9 }, routePrivacyZoneCard: { borderRadius: 15, padding: 14, borderWidth: 1, borderColor: "#C5DCD3", backgroundColor: "#E1EFE9", flexDirection: "row", alignItems: "center", gap: 10 }, routePrivacyZoneCardPaused: { borderColor: "#D9E4DF", backgroundColor: "#F4F6F5" }, routePrivacyZoneCopy: { flex: 1 }, routePrivacyZoneTitle: { color: COLORS.ink, fontSize: 12, fontWeight: "800" }, routePrivacyZoneDetail: { color: COLORS.muted, fontSize: 12, marginTop: 4 }, routePrivacyZoneActions: { gap: 6, alignItems: "flex-end" }, routePrivacyZoneMinorButton: { minHeight: 48, paddingHorizontal: 9, borderRadius: 14, justifyContent: "center", borderWidth: 1, borderColor: "#BFD6CF", backgroundColor: "#FFFFFF" }, routePrivacyZoneMinorText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, routePrivacyZoneRemoveButton: { minHeight: 48, paddingHorizontal: 9, borderRadius: 13, justifyContent: "center", borderWidth: 1, borderColor: "#D9A596", backgroundColor: "#FFF7F4" }, routePrivacyZoneRemoveText: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, routePrivacySettingsBoundary: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 10, paddingHorizontal: 3 },
  analyticsSection: { marginTop: 24 }, analyticsHeading: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", marginBottom: 16 }, localOnlyTag: { color: COLORS.moss, backgroundColor: "#E1EFE9", paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8, fontSize: 12, fontWeight: "800", letterSpacing: .7, marginBottom: 3 }, analyticsCard: { backgroundColor: "#E1EFE9", borderRadius: 15, padding: 17 }, analyticsLabel: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: 1.1 }, analyticsMetrics: { flexDirection: "row", marginTop: 15 }, analyticsMetric: { flex: 1, paddingRight: 6 }, analyticsValue: { color: COLORS.ink, fontSize: 17, fontWeight: "800", letterSpacing: -.6 }, analyticsMetricLabel: { color: COLORS.muted, fontSize: 12, marginTop: 4 }, loadRow: { borderTopWidth: 1, borderTopColor: "#C7DDD5", marginTop: 15, paddingTop: 12, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" }, reportedExertionRow: { borderTopWidth: 1, borderTopColor: "#C7DDD5", marginTop: 12, paddingTop: 12, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" }, loadLabel: { color: COLORS.ink, fontSize: 12, fontWeight: "800", maxWidth: 225 }, loadDetail: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 4, maxWidth: 230 }, loadMethod: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .7, marginLeft: 10 }, reportedExertionTag: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .6, marginLeft: 10 }, coachCard: { marginTop: 12, borderRadius: 15, padding: 17, backgroundColor: COLORS.ink }, coachEyebrow: { color: COLORS.lime, fontSize: 12, fontWeight: "800", letterSpacing: 1 }, coachTitle: { color: "white", fontSize: 19, fontWeight: "800", marginTop: 9, letterSpacing: -.5 }, coachCopy: { color: "#D2E1DB", fontSize: 12, lineHeight: 18, marginTop: 7 }, coachRationale: { color: "#91AEA5", fontSize: 12, lineHeight: 18, marginTop: 9 }, coachSafety: { color: "#B7CBC4", fontSize: 12, lineHeight: 18, marginTop: 11 }, localSignalRow: { flexDirection: "row", borderWidth: 1, borderColor: COLORS.line, borderRadius: 13, paddingVertical: 13, paddingHorizontal: 8, marginTop: 12 }, localSignal: { flex: 1, alignItems: "center", paddingHorizontal: 3 }, localSignalValue: { color: COLORS.ink, fontSize: 13, fontWeight: "800", textAlign: "center" }, localSignalLabel: { color: COLORS.muted, fontSize: 12, marginTop: 4, textAlign: "center" }, sensorBoundary: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 11, paddingHorizontal: 4 },
  sectionHead: { marginTop: 28, flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 16, gap: 8 }, sectionTitle: { color: COLORS.ink, fontSize: 23, letterSpacing: -.7, fontWeight: "800", flexShrink: 1 }, sessionCount: { color: COLORS.muted, fontSize: 12, marginTop: 5 },
  empty: { padding: 29, backgroundColor: "#E1EFE9", borderRadius: 15, alignItems: "center" }, emptySymbol: { color: COLORS.moss, fontSize: 27 }, emptyTitle: { color: COLORS.ink, fontSize: 17, fontWeight: "800", marginTop: 9 }, emptyCopy: { color: COLORS.muted, textAlign: "center", fontSize: 12, lineHeight: 18, marginTop: 6, maxWidth: 255 },
  workoutCard: { flexDirection: "row", alignItems: "center", backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: COLORS.line, borderRadius: 20, padding: 16, marginBottom: 10, minHeight: 94 }, cardIcon: { width: 43, height: 46, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: "#E3EEDD" }, cardIconText: { color: COLORS.moss, fontSize: 22 }, cardIconLabel: { color: COLORS.moss, fontSize: 10, fontWeight: "800" }, routePreview: { width: 50, height: 42, borderRadius: 11, backgroundColor: "#DFF0E5", overflow: "hidden", position: "relative", borderWidth: 1, borderColor: "#C8E4DB" }, routePreviewDetail: { width: 116, height: 76, borderRadius: 13 }, routePreviewEmpty: { alignItems: "center", justifyContent: "center" }, routePreviewEmptyText: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .7 }, routeSegment: { position: "absolute", height: 2, borderRadius: 2, backgroundColor: COLORS.moss }, routeStartDot: { position: "absolute", width: 5, height: 5, left: 5, bottom: 5, borderRadius: 3, backgroundColor: COLORS.orange }, cardCopy: { marginLeft: 10, flex: 1, paddingRight: 8 }, cardTitle: { color: COLORS.ink, fontSize: 14, fontWeight: "800", textTransform: "capitalize" }, cardDetail: { color: COLORS.muted, fontSize: 12, lineHeight: 17, marginTop: 5 }, routeSketchLabel: { color: COLORS.moss, fontSize: 11, marginTop: 5 }, cardValue: { alignItems: "flex-end", maxWidth: 100 }, cardDistance: { color: COLORS.ink, fontSize: 18, fontWeight: "800", letterSpacing: -.5 }, synced: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .5, marginTop: 5 }, pending: { color: COLORS.moss, fontSize: 9, fontWeight: "700", marginTop: 5 }, workoutDetail: { marginBottom: 16, padding: 15, borderRadius: 15, borderWidth: 1, borderColor: "#C7DDD5", backgroundColor: "#F1F5F2" }, detailState: { marginBottom: 16, padding: 15, borderRadius: 15, borderWidth: 1, borderColor: "#C7DDD5", backgroundColor: "#F1F5F2", gap: 8, alignItems: "flex-start" }, detailStateText: { color: COLORS.muted, fontSize: 12, lineHeight: 18 }, detailErrorTitle: { color: COLORS.ink, fontSize: 12, fontWeight: "800" }, workoutDetailHeading: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" }, workoutDetailHeadingCopy: { flex: 1, paddingRight: 10 }, workoutDetailEyebrow: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: 1 }, workoutDetailTitle: { color: COLORS.ink, fontSize: 18, fontWeight: "800", letterSpacing: -.5, marginTop: 6, textTransform: "capitalize" }, hideDetailButton: { minHeight: 48, paddingHorizontal: 10, alignItems: "center", justifyContent: "center", borderRadius: 15, borderWidth: 1, borderColor: "#BFD6CF", backgroundColor: "#FFFFFF" }, hideDetailText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, workoutDetailMetrics: { flexDirection: "row", marginTop: 16, paddingVertical: 12, borderTopWidth: 1, borderBottomWidth: 1, borderColor: "#D1E1DB" }, workoutDetailMetric: { flex: 1, paddingRight: 5 }, workoutDetailMetricValue: { color: COLORS.ink, fontSize: 15, fontWeight: "800", letterSpacing: -.4 }, workoutDetailMetricLabel: { color: COLORS.muted, fontSize: 12, marginTop: 4 }, workoutDetailElapsed: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 10 }, exertionPanel: { marginTop: 15, padding: 13, borderRadius: 12, backgroundColor: "#FFFDF5", borderWidth: 1, borderColor: "#E7DEBA" }, exertionHeading: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" }, exertionHeadingCopy: { flex: 1, paddingRight: 8 }, exertionTitle: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .7 }, exertionValue: { color: COLORS.ink, fontSize: 13, fontWeight: "800", marginTop: 5 }, exertionCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 9 }, exertionOptions: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 11 }, exertionOption: { width: 44, height: 48, borderRadius: 12, borderWidth: 1, borderColor: "#CDDCD4", backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center" }, exertionOptionSelected: { backgroundColor: COLORS.ink, borderColor: COLORS.ink }, exertionOptionText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, exertionOptionTextSelected: { color: COLORS.lime }, clearExertionButton: { minHeight: 48, paddingHorizontal: 9, alignItems: "center", justifyContent: "center", borderRadius: 14, borderWidth: 1, borderColor: "#D8CDB0", backgroundColor: "#FFFFFF" }, clearExertionText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, activityTagsPanel: { marginTop: 15, padding: 13, borderRadius: 12, backgroundColor: "#F8FCF9", borderWidth: 1, borderColor: "#C9DED6" }, activityTagsHeading: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" }, activityTagsHeadingCopy: { flex: 1, paddingRight: 8 }, activityTagsTitle: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .7 }, activityTagsValue: { color: COLORS.ink, fontSize: 13, fontWeight: "800", marginTop: 5 }, activityTagsCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 9 }, activityTagsLoading: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8, marginTop: 11 }, activityTagsLoadingText: { color: COLORS.muted, fontSize: 12 }, activityTagsError: { marginTop: 11, padding: 10, borderRadius: 9, borderWidth: 1, borderColor: "#E8BCA9", backgroundColor: "#FFF4EB" }, activityTagsErrorTitle: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, activityTagsErrorCopy: { color: "#805144", fontSize: 12, lineHeight: 18, marginTop: 4 }, activityTagsRetryButton: { alignSelf: "flex-start", minHeight: 48, paddingHorizontal: 9, borderRadius: 14, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#D9A596", backgroundColor: "#FFFFFF", marginTop: 8 }, activityTagsRetryText: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, activityTagsEmpty: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 10 }, activityTagList: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 10 }, activityTagChip: { minHeight: 48, paddingHorizontal: 9, borderRadius: 14, justifyContent: "center", borderWidth: 1, borderColor: "#BFD6CF", backgroundColor: "#E1EFE9" }, activityTagChipText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, activityTagInputRow: { flexDirection: "row", gap: 7, marginTop: 11 }, activityTagInput: { flex: 1, minHeight: 48, paddingHorizontal: 10, borderRadius: 9, borderWidth: 1, borderColor: "#C7DDD5", backgroundColor: "#FFFFFF", color: COLORS.ink, fontSize: 12 }, activityTagAddButton: { minWidth: 49, minHeight: 48, paddingHorizontal: 10, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: COLORS.moss }, activityTagAddText: { color: "#FFFFFF", fontSize: 12, fontWeight: "800" }, clearActivityTagsButton: { minHeight: 48, paddingHorizontal: 9, alignItems: "center", justifyContent: "center", borderRadius: 14, borderWidth: 1, borderColor: "#D8CDB0", backgroundColor: "#FFFFFF" }, clearActivityTagsText: { color: COLORS.moss, fontSize: 12, fontWeight: "800" }, detailRouteRow: { flexDirection: "row", alignItems: "center", gap: 11, marginTop: 14 }, detailRouteCopy: { flex: 1 }, detailRouteTitle: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: .55, lineHeight: 18 }, detailRouteText: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 5 }, splitPanel: { marginTop: 15, padding: 13, borderRadius: 12, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#D4E2DD" }, splitPanelHeading: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" }, splitPanelTitle: { color: COLORS.ink, fontSize: 12, fontWeight: "800", letterSpacing: .7 }, splitPanelSource: { color: COLORS.muted, fontSize: 12, fontWeight: "800", letterSpacing: .5 }, splitPanelTag: { color: COLORS.moss, backgroundColor: "#E1EFE9", paddingHorizontal: 6, paddingVertical: 4, borderRadius: 6, fontSize: 12, fontWeight: "800", letterSpacing: .5 }, splitPanelCopy: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 10 }, splitList: { marginTop: 9, borderTopWidth: 1, borderColor: "#E1EBE7" }, splitRow: { minHeight: 48, flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderColor: "#E1EBE7" }, splitName: { flex: 1, color: COLORS.ink, fontSize: 12, fontWeight: "800" }, splitTime: { width: 48, color: COLORS.ink, fontSize: 12, fontVariant: ["tabular-nums"], textAlign: "right" }, splitPace: { width: 67, color: COLORS.muted, fontSize: 12, textAlign: "right" }, splitUnavailableTitle: { color: COLORS.ink, fontSize: 12, fontWeight: "800", marginTop: 11 }, splitLimitation: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 8 }, localDataControl: { marginTop: 28, padding: 18, borderRadius: 20, borderWidth: 1, borderColor: COLORS.line, backgroundColor: "#FFFFFF", gap: 16 }, localDataCopy: { width: "100%" }, localDataLabel: { color: COLORS.moss, fontSize: 12, fontWeight: "800", letterSpacing: 1 }, localDataText: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 6 }, clearHistoryButton: { alignSelf: "flex-start", minHeight: 48, paddingHorizontal: 18, alignItems: "center", justifyContent: "center", borderRadius: 16, borderWidth: 1, borderColor: "#D9A596", backgroundColor: "#FFF7F4" }, clearHistoryText: { color: "#A14C35", fontSize: 12, fontWeight: "800" }, footer: { color: COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 34, textAlign: "center", paddingHorizontal: 14 },
});
