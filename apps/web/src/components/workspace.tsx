"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type {
  ApiConnection,
  Goal,
  PlannedSession,
  TrainingPlanWithSessions,
  Workout,
} from "../lib/neuron-api";
import {
  averageHeartRate,
  displayName,
  durationLoad,
  formatActivityDate,
  formatDistance,
  formatDistanceNumber,
  formatDuration,
  formatGoalTargetDate,
  formatGoalValue,
  formatWorkoutPace,
  formatPlannedSessionTime,
  formatTime,
  goalProgressPercent,
  getRoutePreview,
  paceSecondsPerKilometre,
  resolveWorkoutTimeZone,
  totalDistance,
  totalDuration,
  workoutCalendarDateKey,
  workoutPaceTimeLabel,
} from "../lib/workspace";

type ViewId =
  | "overview"
  | "activities"
  | "performance"
  | "training-load"
  | "recovery"
  | "goals"
  | "plans"
  | "coach"
  | "devices"
  | "privacy"
  | "admin";

type IconName =
  | "overview"
  | "activity"
  | "performance"
  | "load"
  | "recovery"
  | "goal"
  | "plan"
  | "coach"
  | "device"
  | "privacy"
  | "admin"
  | "menu"
  | "refresh"
  | "route"
  | "chevron"
  | "more"
  | "clock"
  | "heart"
  | "bolt"
  | "lock"
  | "external";

type NavItem = {
  id: ViewId;
  label: string;
  icon: IconName;
};

type WorkspaceProps = {
  workouts: Workout[];
  connection: ApiConnection;
  usingDemoData: boolean;
  goals: Goal[];
  goalsConnection: ApiConnection;
  trainingPlans: TrainingPlanWithSessions[];
  trainingPlansConnection: ApiConnection;
};

const coreNavigation: NavItem[] = [
  { id: "overview", label: "Overview", icon: "overview" },
  { id: "activities", label: "Activities", icon: "activity" },
  { id: "performance", label: "Performance", icon: "performance" },
  { id: "training-load", label: "Training load", icon: "load" },
  { id: "recovery", label: "Recovery", icon: "recovery" },
];

const planningNavigation: NavItem[] = [
  { id: "goals", label: "Goals", icon: "goal" },
  { id: "plans", label: "Training plans", icon: "plan" },
  { id: "coach", label: "Neuron Coach", icon: "coach" },
];

const settingsNavigation: NavItem[] = [
  { id: "devices", label: "Devices & sources", icon: "device" },
  { id: "privacy", label: "Privacy & data", icon: "privacy" },
  { id: "admin", label: "Admin", icon: "admin" },
];

const pageMeta: Record<ViewId, { eyebrow: string; title: string; copy: string }> = {
  overview: {
    eyebrow: "YOUR TRAINING SPACE",
    title: "Good morning.",
    copy: "A clear view of recent movement, the context around it, and what your data can support today.",
  },
  activities: {
    eyebrow: "ACTIVITY LIBRARY",
    title: "Every session, in context.",
    copy: "Review the routes, recorded pace, heart-rate samples, and source for each synced activity.",
  },
  performance: {
    eyebrow: "PERFORMANCE",
    title: "Progress without guesswork.",
    copy: "Trend the metrics we can calculate honestly, then unlock deeper estimates when the inputs are available.",
  },
  "training-load": {
    eyebrow: "TRAINING LOAD",
    title: "Keep the work in balance.",
    copy: "The current proof of concept shows a transparent session-duration proxy, not a clinical readiness score.",
  },
  recovery: {
    eyebrow: "RECOVERY",
    title: "Context before intensity.",
    copy: "Sleep, HRV, and resting-heart-rate insights appear only after an authorised data source provides them.",
  },
  goals: {
    eyebrow: "GOALS",
    title: "Make the next milestone tangible.",
    copy: "Review account-owned targets and transparent progress derived from your synced workout facts.",
  },
  plans: {
    eyebrow: "TRAINING PLANS",
    title: "Plan the work, retain the choice.",
    copy: "Review account-authored sessions without turning a calendar into an automatic coaching prescription.",
  },
  coach: {
    eyebrow: "NEURON COACH",
    title: "Guidance you can inspect.",
    copy: "Coaching will explain the data and rules behind every suggestion. There are no hidden readiness claims here.",
  },
  devices: {
    eyebrow: "DEVICES & SOURCES",
    title: "Know where each signal began.",
    copy: "Neuron keeps source attribution visible so you can recognise gaps, duplicates, and consent boundaries.",
  },
  privacy: {
    eyebrow: "PRIVACY & DATA",
    title: "Your data, with clear boundaries.",
    copy: "Export, consent, retention, and deletion controls will operate through the authenticated Neuron account API.",
  },
  admin: {
    eyebrow: "WORKSPACE ADMIN",
    title: "System health, without the mystery.",
    copy: "This shell makes the current ingestion status visible while administrative APIs are introduced.",
  },
};

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, React.ReactNode> = {
    overview: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    activity: <><path d="M4 17h3l2.1-9 3.1 12L15 12l1.6 5H20" /><circle cx="4" cy="17" r="1" /></>,
    performance: <><path d="M4 18 9 13l3 3 7-9" /><path d="M15 7h4v4" /></>,
    load: <><path d="M4 19V10M10 19V5M16 19v-7M22 19V8" /><path d="M2 20h22" /></>,
    recovery: <><path d="M12 21a9 9 0 1 1 8.2-12.7A7 7 0 0 0 12 21Z" /><path d="M7 4.5c1.4 1 2.8 1.4 4.3 1.3" /></>,
    goal: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3.2" /><path d="m15.4 8.6 4.9-4.9" /><path d="m17.8 3.7 2.5 2.5" /></>,
    plan: <><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M7 2v4M17 2v4M3 9h18M7 13h4M7 17h7" /></>,
    coach: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5h-6L7 20v-4H6.5A2.5 2.5 0 0 1 4 13.5Z" /><path d="M8 9h8M8 12h5" /></>,
    device: <><rect x="7" y="2" width="10" height="20" rx="2" /><path d="M10 5h4M11 19h2" /></>,
    privacy: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" /></>,
    admin: <><circle cx="12" cy="8" r="3" /><path d="M5 21a7 7 0 0 1 14 0M19 5l2 2M21 5l-2 2" /></>,
    menu: <><path d="M4 7h16M4 12h16M4 17h16" /></>,
    refresh: <><path d="M20 12a8 8 0 0 1-14 5M4 12A8 8 0 0 1 18 7" /><path d="M18 3v4h-4M6 21v-4h4" /></>,
    route: <><circle cx="6" cy="18" r="2" /><circle cx="18" cy="6" r="2" /><path d="M7.8 16.8c4.2-1.3 1.4-7.2 8.4-8.5" /></>,
    chevron: <path d="m9 18 6-6-6-6" />,
    more: <><circle cx="5" cy="12" r="1" fill="currentColor" /><circle cx="12" cy="12" r="1" fill="currentColor" /><circle cx="19" cy="12" r="1" fill="currentColor" /></>,
    clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3.5 2" /></>,
    heart: <path d="M20.8 8.7c0 5.5-8.8 10.4-8.8 10.4S3.2 14.2 3.2 8.7A4.3 4.3 0 0 1 11 6.2l1 1.2 1-1.2a4.3 4.3 0 0 1 7.8 2.5Z" />,
    bolt: <path d="m13.2 2-8 11h6l-.4 9 8-12h-6Z" />,
    lock: <><rect x="6" y="10" width="12" height="10" rx="2" /><path d="M9 10V7a3 3 0 0 1 6 0v3" /></>,
    external: <><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></>,
  };

  return (
    <svg aria-hidden="true" className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}

function StatusPill({ connection, usingDemoData }: Pick<WorkspaceProps, "connection" | "usingDemoData">) {
  const statusClass = connection.state.replace("_", "-");
  const label = (() => {
    if (!usingDemoData && connection.state === "connected") return "Synced";
    if (!usingDemoData && connection.state === "empty") return "Connected · no activities";

    switch (connection.state) {
      case "configuration": return "Setup required · sample";
      case "auth_required": return "Auth required · sample";
      case "unavailable": return "API unavailable · sample";
      case "empty": return "No activities · sample";
      default: return "Sample workspace";
    }
  })();

  return (
    <span className={`connection-pill connection-${statusClass}`} title={connection.message} aria-label={label}>
      <span className="connection-dot" />
      {label}
    </span>
  );
}

function SourceIcon({ activity }: { activity: string }) {
  const symbol = activity === "running" ? "↗" : activity === "cycling" ? "○" : activity === "walking" ? "↗" : "✦";
  return <span className={`activity-symbol activity-${activity}`}>{symbol}</span>;
}

function RoutePreview({ workout }: { workout: Workout }) {
  const route = getRoutePreview(workout.samples);

  if (!route) {
    return (
      <div className="route-preview route-preview-empty" role="status">
        <div className="route-empty-state">
          <span className="route-empty-icon"><Icon name="route" size={22} /></span>
          <strong>No route available</strong>
          <p>This activity has fewer than two valid recorded coordinates.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="route-preview">
      <svg viewBox="0 0 234 182" role="img" aria-label={`${displayName(workout.activity_type)} route preview${route.discontinuityCount ? ` with ${route.discontinuityCount} GPS ${route.discontinuityCount === 1 ? "break" : "breaks"}` : ""}`}>
        <path className="route-grid" d="M14 26H220M14 67H220M14 108H220M14 149H220M36 10V172M86 10V172M136 10V172M186 10V172" />
        {route.paths.map((points, index) => <polyline key={`${points}-${index}`} points={points} className="route-path" />)}
        <circle cx={route.start.x} cy={route.start.y} r="5" className="route-origin" />
        <circle cx={route.finish.x} cy={route.finish.y} r="4" className="route-destination" />
      </svg>
      <div className="route-legend"><span><i className="legend-origin" /> Start</span><span><i className="legend-destination" /> Finish</span>{route.discontinuityCount ? <span>{route.discontinuityCount} GPS {route.discontinuityCount === 1 ? "break" : "breaks"}</span> : null}</div>
    </div>
  );
}

function StatCard({ label, value, detail, tone = "plain", icon }: { label: string; value: string; detail: string; tone?: "plain" | "accent" | "dark" | "muted"; icon: IconName }) {
  return (
    <article className={`stat-card stat-${tone}`}>
      <div className="stat-top"><span>{label}</span><span className="stat-icon"><Icon name={icon} size={16} /></span></div>
      <strong>{value}</strong>
      <p>{detail}</p>
    </article>
  );
}

function SectionHeading({ eyebrow, title, action }: { eyebrow?: string; title: string; action?: React.ReactNode }) {
  return (
    <div className="section-heading">
      <div>
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h2>{title}</h2>
      </div>
      {action}
    </div>
  );
}

function ActivityRows({ workouts, compact = false }: { workouts: Workout[]; compact?: boolean }) {
  if (workouts.length === 0) {
    return <div className="blank-activity"><Icon name="activity" size={20} /><p>No activities to show yet.</p></div>;
  }

  return (
    <div className={`activity-list ${compact ? "activity-list-compact" : ""}`}>
      {workouts.map((workout) => {
        const heartRate = averageHeartRate(workout.samples);
        return (
          <article className="activity-row" key={workout.id}>
            <SourceIcon activity={workout.activity_type} />
            <div className="activity-main">
              <strong>{displayName(workout.activity_type)}</strong>
              <span>{formatActivityDate(workout.started_at, workout.timezone)} · {formatTime(workout.started_at, workout.timezone)} · {displayName(workout.source)}</span>
            </div>
            <div className="activity-measure"><strong>{formatDistance(workout.distance_meters, 2)}</strong><span>distance</span></div>
            <div className="activity-measure hide-mobile"><strong>{formatDuration(workout.duration_seconds)}</strong><span>elapsed</span></div>
            <div className="activity-measure hide-tablet"><strong>{heartRate ? `${heartRate} bpm` : "—"}</strong><span>avg HR</span></div>
            <button type="button" className="icon-button row-more" aria-label={`Open ${displayName(workout.activity_type)} details`}><Icon name="more" size={18} /></button>
          </article>
        );
      })}
    </div>
  );
}

function addCalendarDays(dateKey: string, offset: number): string {
  const date = new Date(`${dateKey}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function weekdayForCalendarDate(dateKey: string): string {
  return new Intl.DateTimeFormat("en", { weekday: "narrow", timeZone: "UTC" })
    .format(new Date(`${dateKey}T12:00:00.000Z`));
}

function WeekBars({ workouts }: { workouts: Workout[] }) {
  const anchorDateKey = workouts[0]
    ? workoutCalendarDateKey(workouts[0].started_at, workouts[0].timezone)
    : null;
  const safeAnchorDateKey = anchorDateKey ?? workoutCalendarDateKey(new Date().toISOString(), "UTC") ?? "1970-01-01";
  const days = Array.from({ length: 7 }, (_, index) => {
    const dateKey = addCalendarDays(safeAnchorDateKey, index - 6);
    const distance = workouts
      .filter((workout) => workoutCalendarDateKey(workout.started_at, workout.timezone) === dateKey)
      .reduce((total, workout) => total + (workout.distance_meters ?? 0), 0);
    return {
      key: dateKey,
      label: weekdayForCalendarDate(dateKey),
      distance,
      isToday: index === 6,
    };
  });
  const maximum = Math.max(...days.map((day) => day.distance), 1);

  return (
    <div className="week-bars" aria-label="Distance by day">
      {days.map((day) => (
        <div className="week-day" key={day.key}>
          <span className="week-value">{day.distance ? `${(day.distance / 1_000).toFixed(1)}` : ""}</span>
          <div className="week-track"><i className={day.isToday ? "week-bar week-bar-today" : "week-bar"} style={{ height: `${Math.max(day.distance ? (day.distance / maximum) * 100 : 5, 5)}%` }} /></div>
          <span className={day.isToday ? "week-label week-label-today" : "week-label"}>{day.label}</span>
        </div>
      ))}
    </div>
  );
}

function ApiNotice({ connection, usingDemoData }: Pick<WorkspaceProps, "connection" | "usingDemoData">) {
  if (!usingDemoData && connection.state === "connected") return null;

  const stateClass = connection.state.replace("_", "-");
  const content = (() => {
    switch (connection.state) {
      case "configuration": return { title: "Connection setup required.", icon: "lock" as const };
      case "auth_required": return { title: "Authentication required.", icon: "lock" as const };
      case "unavailable": return { title: "API unavailable.", icon: "bolt" as const };
      case "empty": return { title: "No synced activities yet.", icon: "activity" as const };
      default: return { title: "Sample data is on.", icon: "activity" as const };
    }
  })();

  return (
    <div className={`api-notice api-${stateClass}`} role="status" aria-live="polite">
      <span className="notice-icon"><Icon name={content.icon} size={17} /></span>
      <p><strong>{content.title}</strong> {connection.message}</p>
    </div>
  );
}

function ingestionStatus(connection: ApiConnection): string {
  switch (connection.state) {
    case "connected": return "Reachable";
    case "empty": return "Reachable · no records";
    case "configuration": return "Not requested";
    case "auth_required": return "Authentication required";
    case "unavailable": return "Unavailable";
  }
}

function authenticationStatus(connection: ApiConnection): { title: string; detail: string } {
  switch (connection.state) {
    case "connected":
    case "empty":
      return {
        title: "Server credential accepted",
        detail: "The browser never receives the bearer token; this workspace does not ship a login provider.",
      };
    case "configuration":
      return {
        title: "Server token not configured",
        detail: "Set NEURON_WEB_BEARER_TOKEN on the web server before requesting account activity.",
      };
    case "auth_required":
      return {
        title: "Credential rejected",
        detail: "Refresh the hosted session integration or replace the server-side token; sample review remains available.",
      };
    case "unavailable":
      return {
        title: "Credential not verified",
        detail: "The API did not respond, so this workspace cannot confirm its server-side credential.",
      };
  }
}

function UnavailableMetric({ label, description }: { label: string; description: string }) {
  return (
    <article className="unavailable-metric">
      <span className="metric-lock"><Icon name="lock" size={14} /></span>
      <div><p>{label}</p><strong>Unavailable</strong><small>{description}</small></div>
    </article>
  );
}

function GoalCard({ goal, index }: { goal: Goal; index: number }) {
  const progress = goal.current_progress;
  const progressPercent = goalProgressPercent(goal);
  const hasProgress = progress !== null && progressPercent !== null;
  const progressColor = index % 2 === 0 ? "var(--moss)" : "#54b59a";
  const ringStyle = hasProgress
    ? { background: `conic-gradient(${progressColor} 0 ${progressPercent}%, #e6efea ${progressPercent}% 100%)` }
    : undefined;
  const countedActivities = progress
    ? `${progress.included_workout_count} ${progress.included_workout_count === 1 ? "workout" : "workouts"} counted from account workout facts.`
    : "The API did not provide a current progress value for this goal.";
  const scope = goal.activity_type
    ? `${displayName(goal.activity_type)} activities only`
    : "All account activities";

  return (
    <article className="panel goal-card">
      <div className="panel-head">
        <div>
          <p className="eyebrow">{displayName(goal.kind)} · {scope}</p>
          <h2>{goal.title}</h2>
        </div>
        <span className={`goal-status goal-status-${goal.status}`}>{displayName(goal.status)}</span>
      </div>
      <div className="goal-progress">
        <div
          className={hasProgress ? "goal-ring" : "goal-ring goal-ring-unknown"}
          style={ringStyle}
          aria-label={hasProgress ? `${Math.round(progressPercent)} percent of target` : "Current progress unavailable"}
        >
          <span>{hasProgress ? `${Math.round(progressPercent)}%` : "—"}</span>
        </div>
        <div>
          <strong>{progress
            ? `${formatGoalValue(progress.value, progress.unit)} of ${formatGoalValue(goal.target_value, goal.target_unit)}`
            : `Target: ${formatGoalValue(goal.target_value, goal.target_unit)}`}</strong>
          <p>{countedActivities}</p>
        </div>
      </div>
      <div className={index % 2 === 0 ? "progress-track" : "progress-track progress-teal"} aria-hidden="true">
        <i style={{ width: `${progressPercent ?? 0}%` }} />
      </div>
      <dl className="goal-facts">
        <div><dt>Target date</dt><dd>{formatGoalTargetDate(goal.target_date)}</dd></div>
        <div><dt>Progress source</dt><dd>{progress ? "Account workout facts" : "Not supplied"}</dd></div>
      </dl>
    </article>
  );
}

function goalPendingContent(connection: ApiConnection): { title: string; copy: string } {
  switch (connection.state) {
    case "configuration":
      return {
        title: "Saved goals need server setup.",
        copy: "No account goals request was made. Activity sample review remains available, but it does not create or simulate saved goals.",
      };
    case "auth_required":
      return {
        title: "Saved goals need a valid credential.",
        copy: "No account goals were loaded. Activity sample review remains available, but it does not create or simulate saved goals.",
      };
    case "unavailable":
      return {
        title: "Saved goals are temporarily unavailable.",
        copy: "No account goals are shown until the authenticated Goals API responds with validated data.",
      };
    case "empty":
      return {
        title: "No saved goals yet.",
        copy: "The authenticated account has no saved goals. This workspace is read-only; create or edit controls are not part of this view.",
      };
    case "connected":
      return {
        title: "No saved goals yet.",
        copy: "The authenticated account has no saved goals. This workspace is read-only; create or edit controls are not part of this view.",
      };
  }
}

function planPendingContent(connection: ApiConnection): { title: string; copy: string } {
  switch (connection.state) {
    case "configuration":
      return {
        title: "Saved plans need server setup.",
        copy: "No account plan request was made. Sample activities do not create or simulate a training calendar.",
      };
    case "auth_required":
      return {
        title: "Saved plans need a valid credential.",
        copy: "No account plan was loaded. Sample activities do not create or simulate a training calendar.",
      };
    case "unavailable":
      return {
        title: "Saved plans are temporarily unavailable.",
        copy: "No saved plan is shown until the authenticated Training Plans API responds with validated plan and session data.",
      };
    case "empty":
    case "connected":
      return {
        title: "No saved plans yet.",
        copy: "The authenticated account has no saved plans. This workspace is read-only; it does not invent a default week or create sessions.",
      };
  }
}

function plannedSessionTarget(session: PlannedSession): string {
  const targets: string[] = [];
  if (session.target_duration_seconds !== null) targets.push(formatDuration(session.target_duration_seconds));
  if (session.target_distance_meters !== null) targets.push(formatDistance(session.target_distance_meters, 2));
  return targets.join(" · ");
}

function TrainingPlanCard({ plan }: { plan: TrainingPlanWithSessions }) {
  return (
    <article className="panel saved-plan-card">
      <div className="panel-head">
        <div>
          <p className="eyebrow">{formatGoalTargetDate(plan.start_date)} — {formatGoalTargetDate(plan.end_date)}</p>
          <h2>{plan.title}</h2>
        </div>
        <span className={`plan-status plan-status-${plan.status}`}>{displayName(plan.status)}</span>
      </div>
      <dl className="plan-facts">
        <div><dt>Linked goal</dt><dd>{plan.goal_id ? "Account goal linked" : "No linked goal"}</dd></div>
        <div><dt>Sessions shown</dt><dd>{plan.sessions.length} bounded records</dd></div>
      </dl>
      {plan.sessions.length > 0 ? (
        <div className="planned-session-list" aria-label={`${plan.title} planned sessions`}>
          {plan.sessions.map((session) => (
            <article className="planned-session-row" key={session.id}>
              <div className="planned-session-icon"><SourceIcon activity={session.activity_type} /></div>
              <div className="planned-session-main">
                <strong>{displayName(session.activity_type)} · {session.effort_label}</strong>
                <span>{formatPlannedSessionTime(session.scheduled_at)} · Target {plannedSessionTarget(session)}</span>
                {session.notes ? <small>{session.notes}</small> : null}
              </div>
              <span className={`session-status session-status-${session.status}`}>{displayName(session.status)}</span>
            </article>
          ))}
        </div>
      ) : (
        <div className="plan-session-empty"><Icon name="plan" size={18} /><span>This saved plan has no scheduled sessions in the current bounded response.</span></div>
      )}
    </article>
  );
}

export default function Workspace({
  workouts,
  connection,
  usingDemoData,
  goals,
  goalsConnection,
  trainingPlans,
  trainingPlansConnection,
}: WorkspaceProps) {
  const router = useRouter();
  const [activeView, setActiveView] = useState<ViewId>("overview");
  const [menuOpen, setMenuOpen] = useState(false);
  const [isRefreshing, startRefresh] = useTransition();
  const orderedWorkouts = useMemo(
    () => [...workouts].sort((left, right) => Date.parse(right.started_at) - Date.parse(left.started_at)),
    [workouts],
  );
  const latest = orderedWorkouts[0];
  const recentActivities = orderedWorkouts.slice(0, 5);
  const displayedActivities = orderedWorkouts.slice(0, 12);
  const allDistance = totalDistance(orderedWorkouts);
  const allDuration = totalDuration(orderedWorkouts);
  const runningActivities = orderedWorkouts.filter((workout) => workout.activity_type === "running");
  const totalLoad = orderedWorkouts.reduce((total, workout) => total + durationLoad(workout), 0);
  const latestHeartRate = latest ? averageHeartRate(latest.samples) : null;
  const latestRoute = latest ? getRoutePreview(latest.samples) : null;
  const latestTimeZone = latest ? resolveWorkoutTimeZone(latest.timezone) : null;
  const latestTimeZoneLabel = latest && latestTimeZone !== latest.timezone.trim()
    ? `${latestTimeZone} (fallback)`
    : latestTimeZone;
  const latestPaceTimeLabel = latest ? workoutPaceTimeLabel(latest) : "elapsed time";
  const meta = pageMeta[activeView];

  const chooseView = (view: ViewId) => {
    setActiveView(view);
    setMenuOpen(false);
  };

  const refresh = () => {
    startRefresh(() => router.refresh());
  };

  const navigation = (label: string, items: NavItem[]) => (
    <div className="nav-section">
      <p className="nav-label">{label}</p>
      {items.map((item) => (
        <button
          className={activeView === item.id ? "sidebar-link sidebar-link-active" : "sidebar-link"}
          key={item.id}
          type="button"
          onClick={() => chooseView(item.id)}
          aria-current={activeView === item.id ? "page" : undefined}
        >
          <Icon name={item.icon} size={18} />
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );

  const overview = () => {
    if (!latest) {
      return <EmptyActivities onChooseActivities={() => chooseView("activities")} />;
    }

    return (
      <>
        <ApiNotice connection={connection} usingDemoData={usingDemoData} />
        <section className="stat-grid" aria-label="Training summary">
          <StatCard label="LATEST DISTANCE" value={formatDistanceNumber(latest.distance_meters, 2)} detail={latest.distance_meters ? "km · latest activity" : "No distance supplied"} tone="dark" icon="route" />
          <StatCard label={latestPaceTimeLabel === "moving time" ? "MOVING PACE" : "ELAPSED PACE"} value={formatWorkoutPace(latest)} detail={`Calculated from ${latestPaceTimeLabel}`} tone="plain" icon="clock" />
          <StatCard label="DURATION LOAD" value={`${totalLoad}`} detail="Moving time when recorded" tone="accent" icon="bolt" />
          <StatCard label="READINESS" value="—" detail="Needs sleep + HRV inputs" tone="muted" icon="recovery" />
        </section>

        <section className="overview-primary-grid">
          <article className="panel route-card">
            <div className="panel-head">
              <div><p className="eyebrow">LATEST ACTIVITY</p><h2>{displayName(latest.activity_type)}</h2></div>
              <button type="button" className="quiet-action" onClick={() => chooseView("activities")}>Details <Icon name="chevron" size={15} /></button>
            </div>
            <RoutePreview workout={latest} />
            <div className="route-summary">
              <div><span>Started</span><strong>{formatActivityDate(latest.started_at, latest.timezone)} · {formatTime(latest.started_at, latest.timezone)}</strong></div>
              <div><span>Source</span><strong>{displayName(latest.source)}</strong></div>
              <div><span>Route</span><strong>{latestRoute ? `${latestRoute.coordinateCount} coordinates${latestRoute.discontinuityCount ? ` · ${latestRoute.discontinuityCount} GPS ${latestRoute.discontinuityCount === 1 ? "break" : "breaks"}` : ""}` : "No route"}</strong></div>
            </div>
          </article>

          <article className="panel movement-card">
            <div className="panel-head"><div><p className="eyebrow">ACTIVITY DISTRIBUTION</p><h2>Recent movement</h2></div><span className="subtle-chip">{orderedWorkouts.length} sessions</span></div>
            <WeekBars workouts={orderedWorkouts} />
            <div className="movement-total"><div><span>Recorded distance</span><strong>{formatDistance(allDistance, 2)}</strong></div><div><span>Recorded time</span><strong>{formatDuration(allDuration)}</strong></div></div>
            <p className="panel-note">Distance is calculated from synced activities that report a distance value.</p>
          </article>
        </section>

        <section className="split-section">
          <article className="panel activity-panel">
            <SectionHeading eyebrow="RECENTLY SYNCED" title="Activity feed" action={<button type="button" className="quiet-action" onClick={() => chooseView("activities")}>View all <Icon name="chevron" size={15} /></button>} />
            <ActivityRows workouts={recentActivities} compact />
          </article>
          <article className="coach-card">
            <div className="coach-orb"><Icon name="coach" size={24} /></div>
            <p className="eyebrow">NEURON COACH · PREVIEW</p>
            <h2>Let the inputs lead.</h2>
            <p>Connect sleep or HRV through an authorised source before Neuron gives recovery-aware training guidance.</p>
            <button type="button" className="coach-action" onClick={() => chooseView("coach")}>Review coach status <Icon name="chevron" size={15} /></button>
          </article>
        </section>
      </>
    );
  };

  const activities = () => (
    <>
      <ApiNotice connection={connection} usingDemoData={usingDemoData} />
      <section className="data-summary-row">
        <div><span>ACTIVITIES</span><strong>{orderedWorkouts.length}</strong><small>{usingDemoData ? "sample sessions" : "synced sessions"}</small></div>
        <div><span>TOTAL DISTANCE</span><strong>{formatDistance(allDistance, 2)}</strong><small>reported by activities</small></div>
        <div><span>TOTAL TIME</span><strong>{formatDuration(allDuration)}</strong><small>elapsed duration</small></div>
        <div><span>AVG HR</span><strong>{latestHeartRate ? `${latestHeartRate} bpm` : "—"}</strong><small>latest activity</small></div>
      </section>
      <section className="panel activity-table-panel">
        <div className="panel-head table-heading"><div><p className="eyebrow">HISTORY</p><h2>Activity library</h2></div><button type="button" className="outline-action">Newest first <Icon name="chevron" size={14} /></button></div>
        <div className="activity-table-labels"><span>Activity</span><span>Distance</span><span className="hide-mobile">Elapsed</span><span className="hide-tablet">Average heart rate</span><span aria-hidden="true" /></div>
        <ActivityRows workouts={displayedActivities} />
      </section>
      {latest ? <section className="activity-detail-grid"><article className="panel route-card compact-route"><div className="panel-head"><div><p className="eyebrow">ROUTE PREVIEW</p><h2>{displayName(latest.activity_type)}</h2></div><span className="subtle-chip">{latestRoute ? `${latestRoute.coordinateCount} coordinates${latestRoute.discontinuityCount ? " · interrupted" : ""}` : "No route data"}</span></div><RoutePreview workout={latest} /></article><article className="panel split-panel"><p className="eyebrow">LATEST ACTIVITY</p><h2>What we can verify</h2><div className="detail-metrics"><div><span>{latestPaceTimeLabel === "moving time" ? "Moving pace" : "Elapsed pace"}</span><strong>{formatWorkoutPace(latest)}</strong></div><div><span>Avg heart rate</span><strong>{latestHeartRate ? `${latestHeartRate} bpm` : "No samples"}</strong></div><div><span>Activity timezone</span><strong>{latestTimeZoneLabel}</strong></div></div><p className="panel-note">Route display uses valid coordinates and preserves GPS reacquisition breaks. Pace and duration load use moving time when recorded; older activities retain elapsed-time fallback.</p></article></section> : null}
    </>
  );

  const performance = () => {
    const longest = orderedWorkouts.reduce<Workout | undefined>((current, workout) => (!current || (workout.distance_meters ?? 0) > (current.distance_meters ?? 0) ? workout : current), undefined);
    const pacedRuns = runningActivities.filter((workout) => workout.distance_meters !== null && workout.distance_meters >= 500 && paceSecondsPerKilometre(workout) !== null);
    const fastest = pacedRuns
      .slice()
      .sort((left, right) => (paceSecondsPerKilometre(left) ?? Number.POSITIVE_INFINITY) - (paceSecondsPerKilometre(right) ?? Number.POSITIVE_INFINITY))[0];
    return (
      <>
        <ApiNotice connection={connection} usingDemoData={usingDemoData} />
        <section className="stat-grid three-up">
          <StatCard label="LONGEST SESSION" value={longest ? formatDistance(longest.distance_meters, 2) : "—"} detail={longest ? `${displayName(longest.activity_type)} · recorded` : "No distance available"} icon="route" />
          <StatCard label="FASTEST RECORDED PACE" value={fastest ? formatWorkoutPace(fastest) : "—"} detail={fastest ? "Moving time when recorded · ≥ 500 m" : "Needs a qualifying run"} tone="accent" icon="performance" />
          <StatCard label="VO₂ MAX" value="Unavailable" detail="Needs validated pace + HR model" tone="muted" icon="heart" />
        </section>
        <section className="performance-grid">
          <article className="panel trend-card"><div className="panel-head"><div><p className="eyebrow">RECORDED PACE TREND</p><h2>Running sessions</h2></div><span className="subtle-chip">Deterministic</span></div><div className="trend-frame"><div className="trend-axis"><span>Fast</span><span>Slow</span></div><svg viewBox="0 0 520 200" role="img" aria-label="Recorded pace trend for running sessions"><path className="chart-rule" d="M0 30H520M0 80H520M0 130H520M0 180H520" />{pacedRuns.length > 0 ? <polyline className="pace-line" points={pacedRuns.slice().reverse().map((workout, index, list) => { const pace = paceSecondsPerKilometre(workout) ?? 0; const y = Math.max(25, Math.min(175, 185 - ((520 - Math.min(pace, 520)) / 240) * 130)); const x = list.length === 1 ? 260 : 22 + (index / (list.length - 1)) * 476; return `${x.toFixed(1)},${y.toFixed(1)}`; }).join(" ")} /> : null}</svg></div><div className="trend-caption"><span>Uses moving time when recorded; otherwise elapsed duration.</span><span>{pacedRuns.length} paced running sessions</span></div></article>
          <article className="panel records-card"><p className="eyebrow">PERSONAL RECORDS</p><h2>Verified from synced activity</h2><div className="record-list"><div><span>Longest recorded distance</span><strong>{longest ? formatDistance(longest.distance_meters, 2) : "—"}</strong><small>{longest ? formatActivityDate(longest.started_at, longest.timezone) : "Awaiting activity"}</small></div><div><span>Fastest recorded pace</span><strong>{fastest ? formatWorkoutPace(fastest) : "—"}</strong><small>{fastest ? formatActivityDate(fastest.started_at, fastest.timezone) : "Awaiting qualifying run"}</small></div></div></article>
        </section>
        <section className="unavailable-strip"><UnavailableMetric label="Race forecast" description="Requires a validated performance model and history." /><UnavailableMetric label="Running dynamics" description="Requires a compatible sensor source." /><UnavailableMetric label="Performance condition" description="Requires calibrated baseline data." /></section>
      </>
    );
  };

  const trainingLoad = () => (
    <>
      <ApiNotice connection={connection} usingDemoData={usingDemoData} />
      <section className="stat-grid three-up"><StatCard label="RECORDED LOAD" value={`${totalLoad}`} detail="Moving time when recorded" tone="dark" icon="load" /><StatCard label="RECORDED TIME" value={formatDuration(allDuration)} detail={`${orderedWorkouts.length} elapsed activities`} icon="clock" /><StatCard label="ACUTE / CHRONIC" value="—" detail="Needs calibrated weekly history" tone="muted" icon="recovery" /></section>
      <section className="load-layout"><article className="panel load-chart-card"><div className="panel-head"><div><p className="eyebrow">SESSION DISTRIBUTION</p><h2>Load by activity</h2></div><span className="subtle-chip">Transparent proxy</span></div><div className="load-list">{orderedWorkouts.slice(0, 7).map((workout) => { const load = durationLoad(workout); const maximum = Math.max(...orderedWorkouts.slice(0, 7).map(durationLoad), 1); return <div className="load-row" key={workout.id}><div><span>{displayName(workout.activity_type)}</span><small>{formatActivityDate(workout.started_at, workout.timezone)}</small></div><div className="load-bar-track"><i style={{ width: `${Math.max(8, (load / maximum) * 100)}%` }} /></div><strong>{load}</strong></div>; })}</div><p className="panel-note">Load uses moving minutes when activity records them, then falls back to elapsed minutes with a visible activity adjustment. It is not a physiological strain score.</p></article><article className="panel load-explainer"><div className="explainer-icon"><Icon name="bolt" size={23} /></div><p className="eyebrow">HOW IT WORKS TODAY</p><h2>No black box.</h2><p>Until heart-rate zones, RPE, and baseline history are available, Neuron reports a simple duration-based proxy. Every input is visible in the activity list.</p><button type="button" className="quiet-action" onClick={() => chooseView("activities")}>Inspect activities <Icon name="chevron" size={15} /></button></article></section>
    </>
  );

  const recovery = () => (
    <>
      <section className="recovery-hero"><div><p className="eyebrow">READINESS IS INTENTIONALLY QUIET</p><h2>No recovery score yet.</h2><p>Neuron will only estimate recovery after it has authorised sleep, HRV, resting-heart-rate, and recent-workload context. It will never invent a readiness number from a phone workout alone.</p></div><div className="recovery-seal"><span>—</span><small>Not calibrated</small></div></section>
      <section className="unavailable-grid"><UnavailableMetric label="HRV baseline" description="Connect authorised HRV records to begin a baseline." /><UnavailableMetric label="Sleep duration" description="Connect a supported Health Connect sleep source." /><UnavailableMetric label="Resting heart rate" description="Needs recurring resting measurements." /><UnavailableMetric label="Readiness" description="Appears after enough of the above inputs exist." /></section>
      <section className="panel recovery-checklist"><SectionHeading eyebrow="DATA READINESS" title="What Neuron still needs" /><ol><li><span>1</span><div><strong>Authorised health source</strong><p>Health Connect availability depends on the data a connected app writes and the permissions you allow.</p></div><i className="check-state">Pending</i></li><li><span>2</span><div><strong>Baseline window</strong><p>Neuron needs a consistent history before it can compare a day against your own normal.</p></div><i className="check-state">Pending</i></li><li><span>3</span><div><strong>Explainable model</strong><p>Any future readiness factor will be shown with its source and confidence, not hidden behind a single label.</p></div><i className="check-state">Planned</i></li></ol></section>
    </>
  );

  const goalsView = () => {
    if (goalsConnection.state === "connected" && goals.length > 0) {
      return (
        <>
          <section className="goal-notice goal-notice-live" role="status">
            <Icon name="goal" size={23} />
            <div><strong>Saved account goals.</strong><p>{goalsConnection.message} Progress is supplied by the API from account workout facts; this view does not calculate or edit it.</p></div>
          </section>
          <section className="goal-grid" aria-label="Saved goals">
            {goals.map((goal, index) => <GoalCard key={goal.id} goal={goal} index={index} />)}
          </section>
        </>
      );
    }

    const pending = goalPendingContent(goalsConnection);
    return (
      <>
        <section className="goal-notice goal-notice-pending" role="status">
          <Icon name={goalsConnection.state === "unavailable" ? "bolt" : "lock"} size={23} />
          <div><strong>{pending.title}</strong><p>{goalsConnection.message}</p></div>
        </section>
        <section className="panel goal-empty">
          <div className="empty-illustration"><Icon name="goal" size={23} /></div>
          <div><p className="eyebrow">ACCOUNT GOALS</p><h2>{pending.title}</h2><p>{pending.copy}</p></div>
        </section>
      </>
    );
  };

  const plans = () => {
    if (trainingPlansConnection.state !== "connected" || trainingPlans.length === 0) {
      const pending = planPendingContent(trainingPlansConnection);
      return (
        <>
          <section className="goal-notice goal-notice-pending" role="status">
            <Icon name={trainingPlansConnection.state === "unavailable" ? "bolt" : "lock"} size={23} />
            <div><strong>{pending.title}</strong><p>{trainingPlansConnection.message}</p></div>
          </section>
          <section className="panel goal-empty">
            <div className="empty-illustration"><Icon name="plan" size={23} /></div>
            <div><p className="eyebrow">ACCOUNT TRAINING PLANS</p><h2>{pending.title}</h2><p>{pending.copy}</p></div>
          </section>
        </>
      );
    }

    return (
      <>
        <section className="plan-banner"><div><p className="eyebrow">SAVED ACCOUNT PLANS</p><h2>Make the next session explicit.</h2><p>{trainingPlansConnection.message} These are account-authored calendar targets, shown read-only here. Neuron does not infer compliance, adjust the plan, or turn it into medical or performance advice.</p></div><div className="plan-stamp"><Icon name="plan" size={21} /><span>Read only</span></div></section>
        <section className="saved-plan-grid" aria-label="Saved account training plans">
          {trainingPlans.map((plan) => <TrainingPlanCard key={plan.id} plan={plan} />)}
        </section>
        <section className="plan-footer-grid"><article className="panel"><p className="eyebrow">COMPLIANCE</p><h2>Not inferred</h2><p>Completed plan-session labels are explicit account data. Neuron does not automatically match a workout to a planned session yet.</p></article><article className="panel"><p className="eyebrow">ADAPTATION</p><h2>Not automated</h2><p>Future plan changes must cite the available training and recovery evidence and remain reviewable and overrideable.</p></article></section>
      </>
    );
  };

  const coach = () => (
    <>
      <section className="coach-hero"><div className="coach-hero-badge"><Icon name="coach" size={28} /></div><div><p className="eyebrow">EXPLAINABLE COACHING</p><h2>Advice should show its work.</h2><p>Neuron Coach is deliberately waiting for stable activity, recovery, and goal inputs. When it speaks, it will identify the data source, reasoning, confidence, and safety boundary.</p></div></section>
      <section className="coach-principles"><article><span>01</span><h2>Observe</h2><p>Sync deterministic activity facts first: route, elapsed time, distance, source, and available heart-rate samples.</p></article><article><span>02</span><h2>Explain</h2><p>Show the evidence behind each suggestion rather than treating a score as an instruction.</p></article><article><span>03</span><h2>Adapt</h2><p>Only adapt a plan when the user has sufficient data and the change can be understood and overridden.</p></article></section>
      <section className="panel coach-empty-state"><div><p className="eyebrow">TODAY’S COACHING</p><h2>Not enough authorised context.</h2><p>There are {orderedWorkouts.length} visible {orderedWorkouts.length === 1 ? "activity" : "activities"}, but no sleep, HRV, resting-heart-rate, or saved-goal API data to support an individual recommendation.</p></div><button type="button" className="quiet-action" onClick={() => chooseView("recovery")}>Review recovery inputs <Icon name="chevron" size={15} /></button></section>
    </>
  );

  const devices = () => {
    const devices = Array.from(new Set(orderedWorkouts.map((workout) => workout.device_id)));
    const sources = Array.from(new Set(orderedWorkouts.map((workout) => workout.source)));
    return (
      <>
        <ApiNotice connection={connection} usingDemoData={usingDemoData} />
        <section className="device-summary"><div><Icon name="device" size={20} /><span>Observed devices</span><strong>{devices.length}</strong></div><div><Icon name="activity" size={20} /><span>Observed sources</span><strong>{sources.length}</strong></div><div><Icon name="route" size={20} /><span>Synced activities</span><strong>{orderedWorkouts.length}</strong></div></section>
        <section className="panel connections-panel"><SectionHeading eyebrow="CURRENT ACTIVITY SOURCES" title="Source attribution" /><div className="connection-list">{sources.map((source) => <article key={source}><span className="source-logo"><Icon name="device" size={18} /></span><div><strong>{displayName(source)}</strong><p>{orderedWorkouts.filter((workout) => workout.source === source).length} activity records visible in this workspace</p></div><span className="connected-tag">Observed</span></article>)}<article className="connection-coming"><span className="source-logo"><Icon name="heart" size={18} /></span><div><strong>Health Connect</strong><p>Available after Android permissions and source validation are implemented.</p></div><span className="pending-tag">Planned</span></article><article className="connection-coming"><span className="source-logo"><Icon name="activity" size={18} /></span><div><strong>Provider imports</strong><p>Optional providers will be added only where their policies and consent flow allow it.</p></div><span className="pending-tag">Future</span></article></div></section>
        <section className="device-info-grid"><article className="panel"><p className="eyebrow">SOURCE RULE</p><h2>Keep origins visible.</h2><p>Every activity carries its original source and device identifier so sync diagnostics can detect duplicates later.</p></article><article className="panel"><p className="eyebrow">CURRENT LIMIT</p><h2>No device directory yet.</h2><p>The current API exposes activity records. A dedicated authenticated device inventory will add names, permissions, last-sync time, and revoke controls.</p></article></section>
      </>
    );
  };

  const privacy = () => (
    <>
      <section className="privacy-hero"><div><span className="privacy-badge"><Icon name="privacy" size={24} /></span><p className="eyebrow">PRIVACY IS A PRODUCT SURFACE</p><h2>Understand the state before you consent.</h2><p>The POC API does not yet expose accounts, consent, export, retention, or deletion operations. Those controls must arrive with authentication—not as a hidden afterthought.</p></div><span className="subtle-chip">Controls in design</span></section>
      <section className="privacy-grid"><article className="panel privacy-card"><Icon name="external" size={20} /><h2>Export</h2><p>Download your account data and activity records in a portable format.</p><span>Pending authenticated API</span></article><article className="panel privacy-card"><Icon name="privacy" size={20} /><h2>Consent</h2><p>Review and revoke provider and health-data permissions by source.</p><span>Pending consent model</span></article><article className="panel privacy-card"><Icon name="clock" size={20} /><h2>Retention</h2><p>Choose how long raw activity and provider data remain available.</p><span>Pending retention policy</span></article><article className="panel privacy-card"><Icon name="lock" size={20} /><h2>Deletion</h2><p>Request deletion with a traceable outcome and defined retention boundary.</p><span>Pending deletion workflow</span></article></section>
      <section className="panel data-scope"><SectionHeading eyebrow="CURRENT PROOF-OF-CONCEPT DATA" title="What this workspace can currently read" /><div><span><i /> Workout identifier, activity type, source, timing, duration, and reported distance</span><span><i /> Route samples and heart-rate samples only when uploaded with an activity</span><span><i /> Read-only account goals: target, status, optional date, and API-computed progress from workout facts</span><span><i /> Read-only account plans and explicit session targets; no automatic workout matching or plan adaptation</span><span><i /> No health, sleep, HRV, profile, or account-management endpoint is read by this page</span></div></section>
    </>
  );

  const admin = () => (
    <>
      <section className="admin-status-grid">
        <article className={`admin-status ${connection.state === "connected" || connection.state === "empty" ? "admin-ok" : "admin-warning"}`}>
          <span className="admin-indicator" />
          <div><p>Workout ingestion</p><strong>{ingestionStatus(connection)}</strong><small>{connection.message}</small></div>
        </article>
        <article className={`admin-status ${connection.state === "connected" || connection.state === "empty" ? "admin-ok" : ""}`}>
          <span className="admin-indicator" />
          <div><p>Server-side access</p><strong>{authenticationStatus(connection).title}</strong><small>{authenticationStatus(connection).detail}</small></div>
        </article>
        <article className="admin-status">
          <span className="admin-indicator admin-neutral" />
          <div><p>Audit events</p><strong>Not exposed</strong><small>Admin audit APIs are not part of the current FastAPI surface.</small></div>
        </article>
      </section>
      <section className="panel system-table"><SectionHeading eyebrow="SYSTEM CHECKS" title="Current workspace evidence" /><div className="system-rows"><div><span>Endpoints</span><strong>GET /v1/workouts · /v1/goals · /v1/training-plans</strong><i>Read only</i></div><div><span>Response models</span><strong>WorkoutRead[] · GoalRead[] · TrainingPlanRead[]</strong><i>Validated in client</i></div><div><span>Workspace refresh</span><strong>{new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", second: "2-digit" }).format(new Date(connection.checkedAt))}</strong><i>Server fetch</i></div><div><span>Visible activities</span><strong>{usingDemoData ? "Sample dataset" : `${orderedWorkouts.length} API records`}</strong><i>{usingDemoData ? "Fallback" : "Live"}</i></div><div><span>Saved goals</span><strong>{goalsConnection.state === "connected" ? `${goals.length} API records` : "Not loaded"}</strong><i>{goalsConnection.state === "connected" ? "Live" : goalsConnection.state}</i></div><div><span>Saved plans</span><strong>{trainingPlansConnection.state === "connected" ? `${trainingPlans.length} API records` : "Not loaded"}</strong><i>{trainingPlansConnection.state === "connected" ? "Live" : trainingPlansConnection.state}</i></div></div></section>
      <section className="panel admin-next"><p className="eyebrow">NEXT ADMIN MILESTONE</p><h2>Authenticated operational control.</h2><p>Once identity, user isolation, and audit storage are in place, this view can surface ingestion failures, consent transitions, provider sync health, and protected support tooling.</p></section>
    </>
  );

  const renderView = () => {
    switch (activeView) {
      case "activities": return activities();
      case "performance": return performance();
      case "training-load": return trainingLoad();
      case "recovery": return recovery();
      case "goals": return goalsView();
      case "plans": return plans();
      case "coach": return coach();
      case "devices": return devices();
      case "privacy": return privacy();
      case "admin": return admin();
      default: return overview();
    }
  };

  return (
    <main className="workspace-shell">
      <aside className={menuOpen ? "workspace-sidebar sidebar-open" : "workspace-sidebar"}>
        <div className="sidebar-brand"><span className="brand-mark">n</span><span>neuron</span></div>
        <div className="sidebar-scroll">
          {navigation("WORKSPACE", coreNavigation)}
          {navigation("PLANNING", planningNavigation)}
          {navigation("SYSTEM", settingsNavigation)}
        </div>
        <div className="sidebar-footer"><div className="footer-avatar">NR</div><div><strong>Neuron workspace</strong><span>Product preview</span></div><Icon name="more" size={18} /></div>
      </aside>
      {menuOpen ? <button type="button" className="menu-scrim" aria-label="Close navigation" onClick={() => setMenuOpen(false)} /> : null}

      <div className="workspace-main">
        <header className="topbar">
          <button type="button" className="icon-button mobile-menu" aria-label="Open navigation" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}><Icon name="menu" size={20} /></button>
          <div className="breadcrumb"><span>Workspace</span><Icon name="chevron" size={14} /><strong>{pageMeta[activeView].title.replace(".", "")}</strong></div>
          <div className="topbar-actions"><StatusPill connection={connection} usingDemoData={usingDemoData} /><button type="button" className="refresh-button" onClick={refresh} disabled={isRefreshing}><Icon name="refresh" size={15} />{isRefreshing ? "Refreshing" : "Refresh"}</button><button type="button" className="avatar-button" aria-label="Account menu">NR</button></div>
        </header>
        <div className="content-wrap">
          <header className="page-intro"><div><p className="eyebrow">{meta.eyebrow}</p><h1>{meta.title}</h1><p>{meta.copy}</p></div>{activeView === "overview" ? <div className="intro-date"><span>{new Intl.DateTimeFormat("en-IN", { weekday: "long", month: "short", day: "numeric" }).format(new Date())}</span><small>{usingDemoData ? "Review mode" : "Synced workspace"}</small></div> : null}</header>
          {renderView()}
        </div>
      </div>
    </main>
  );
}

function EmptyActivities({ onChooseActivities }: { onChooseActivities: () => void }) {
  return <section className="panel empty-screen"><div className="empty-illustration"><Icon name="activity" size={25} /></div><p className="eyebrow">NO SYNCED ACTIVITY</p><h2>Start with a workout on Android.</h2><p>Once it finishes and syncs, Neuron will show its route, recorded pace, duration, source, and available heart-rate samples here.</p><button type="button" className="outline-action" onClick={onChooseActivities}>Open activity library</button></section>;
}
