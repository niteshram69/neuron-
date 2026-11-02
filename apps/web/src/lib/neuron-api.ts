import "server-only";

import { parseGoalsPayload, type Goal } from "./goals";
import {
  parsePlannedSessionsPayload,
  parseTrainingPlansPayload,
  type TrainingPlanWithSessions,
} from "./training-plans";
import { parseWorkoutPayload, type Workout } from "./workout-contract";

export type { Goal } from "./goals";
export type { PlannedSession, TrainingPlan, TrainingPlanWithSessions } from "./training-plans";
export type { Workout, WorkoutSample } from "./workout-contract";

export type ApiConnection = {
  /**
   * `configuration` deliberately means no request was made. Keeping it
   * separate from `auth_required` and `unavailable` makes the sample
   * workspace an honest review mode rather than a disguised account view.
   */
  state: "connected" | "empty" | "configuration" | "auth_required" | "unavailable";
  message: string;
  checkedAt: string;
};

export type WorkoutApiResult = {
  connection: ApiConnection;
  workouts: Workout[];
};

export type GoalApiResult = {
  connection: ApiConnection;
  goals: Goal[];
};

/** A bounded, read-only view of account-authored plans and their sessions. */
export type TrainingPlansApiResult = {
  connection: ApiConnection;
  plans: TrainingPlanWithSessions[];
};

const REQUEST_TIMEOUT_MS = 4_000;
const GOAL_LIST_LIMIT = 20;
const TRAINING_PLAN_LIST_LIMIT = 12;
const PLANNED_SESSION_LIST_LIMIT = 50;

type ApiConfiguration =
  | { ok: true; endpoint: string; bearerToken: string }
  | { ok: false; message: string };

class PlanningFetchError extends Error {
  constructor(
    readonly connectionState: Extract<ApiConnection["state"], "auth_required" | "unavailable">,
    message: string,
  ) {
    super(message);
    this.name = "PlanningFetchError";
  }
}

/**
 * This module is only called by the App Router server component. The bearer
 * value is intentionally never returned from this module or passed through
 * to a client component. Do not rename it to a `NEXT_PUBLIC_*` variable.
 */
function apiConfigurationFromEnvironment(): ApiConfiguration {
  const bearerToken = process.env.NEURON_WEB_BEARER_TOKEN?.trim();
  if (!bearerToken) {
    return {
      ok: false,
      message: "A server-side web credential is not configured, so no authenticated Neuron API request was made. Sample data is available in review mode.",
    };
  }

  // Reject control characters rather than letting a fetch implementation throw
  // or normalize an unsafe Authorization header value.
  if (/[\u0000-\u001F\u007F]/u.test(bearerToken)) {
    return {
      ok: false,
      message: "The server-side web credential is not valid for an HTTP Authorization header. No authenticated Neuron API request was made.",
    };
  }

  const configuredEndpoint = process.env.NEURON_API_URL?.trim() || "http://localhost:8000";
  let endpoint: URL;
  try {
    endpoint = new URL(configuredEndpoint);
  } catch {
    return {
      ok: false,
      message: "The Neuron API URL is not configured as a valid absolute HTTP URL. No authenticated Neuron API request was made.",
    };
  }

  const isLoopback = endpoint.hostname === "localhost" ||
    endpoint.hostname === "127.0.0.1" ||
    endpoint.hostname === "[::1]";
  const productionRequiresHttps = process.env.NODE_ENV === "production" && !isLoopback;
  if ((endpoint.protocol !== "http:" && endpoint.protocol !== "https:") ||
    endpoint.username ||
    endpoint.password ||
    (productionRequiresHttps && endpoint.protocol !== "https:")) {
    return {
      ok: false,
      message: productionRequiresHttps
        ? "A hosted production Neuron API URL must use HTTPS without embedded credentials. No authenticated Neuron API request was made."
        : "The Neuron API URL must be an absolute HTTP(S) URL without embedded credentials. No authenticated Neuron API request was made.",
    };
  }

  return {
    ok: true,
    endpoint: endpoint.toString().replace(/\/$/, ""),
    bearerToken,
  };
}

function byMostRecent(left: Workout, right: Workout): number {
  return Date.parse(right.started_at) - Date.parse(left.started_at);
}

/**
 * Fetch the one product endpoint currently exposed by the FastAPI POC.
 *
 * This is deliberately an authenticated server-side fetch: if a bearer token
 * has not been explicitly configured, it returns a configuration state before
 * reaching the API. That prevents a hosted web workspace from accidentally
 * making an anonymous aggregate request to a backend that requires identity.
 * Failure is represented as data so the dashboard can show an explicit sample
 * review workspace instead of becoming a blank page.
 */
export async function getWorkoutsForWorkspace(): Promise<WorkoutApiResult> {
  const checkedAt = new Date().toISOString();
  const configuration = apiConfigurationFromEnvironment();

  if (!configuration.ok) {
    return {
      workouts: [],
      connection: {
        state: "configuration",
        message: configuration.message,
        checkedAt,
      },
    };
  }

  try {
    const response = await fetch(`${configuration.endpoint}/v1/workouts`, {
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${configuration.bearerToken}`,
      },
    });

    if (response.status === 401 || response.status === 403) {
      return {
        workouts: [],
        connection: {
          state: "auth_required",
          message: "The configured server-side credential was not accepted. No account activity was loaded; sample data remains available in review mode.",
          checkedAt,
        },
      };
    }

    if (!response.ok) {
      return {
        workouts: [],
        connection: {
          state: "unavailable",
          message: `The Neuron API returned ${response.status}. Sample data is available in review mode while the service is unavailable.`,
          checkedAt,
        },
      };
    }

    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) {
      return {
        workouts: [],
        connection: {
          state: "unavailable",
          message: "The Neuron API returned an unexpected response. Sample data is available in review mode while the response is corrected.",
          checkedAt,
        },
      };
    }

    const workouts = payload
      .map(parseWorkoutPayload)
      .filter((workout): workout is Workout => workout !== null)
      .sort(byMostRecent);

    if (workouts.length === 0) {
      return {
        workouts,
        connection: {
          state: "empty",
          message: "The Neuron API is connected, but no synced activities are available yet.",
          checkedAt,
        },
      };
    }

    return {
      workouts,
      connection: {
        state: "connected",
        message: `${workouts.length} synced ${workouts.length === 1 ? "activity" : "activities"} from the Neuron API.`,
        checkedAt,
      },
    };
  } catch {
    return {
        workouts: [],
        connection: {
          state: "unavailable",
          message: "The Neuron API is unavailable. Sample data is available in review mode while the service is unavailable.",
          checkedAt,
        },
      };
  }
}

/**
 * Fetch a deliberately bounded list of account-owned goals through the same
 * server-only bearer path as workouts. The rendered client receives only goal
 * facts and connection state; it never receives the bearer value.
 *
 * Goals are not synthesized from the sample activity dataset. If account
 * access is unavailable, the workspace remains reviewable with sample
 * activities while the Goals view truthfully says that saved goals were not
 * loaded.
 */
export async function getGoalsForWorkspace(): Promise<GoalApiResult> {
  const checkedAt = new Date().toISOString();
  const configuration = apiConfigurationFromEnvironment();

  if (!configuration.ok) {
    return {
      goals: [],
      connection: {
        state: "configuration",
        message: `${configuration.message} Saved goals are unavailable in sample review mode.`,
        checkedAt,
      },
    };
  }

  try {
    const response = await fetch(`${configuration.endpoint}/v1/goals?limit=${GOAL_LIST_LIMIT}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${configuration.bearerToken}`,
      },
    });

    if (response.status === 401 || response.status === 403) {
      return {
        goals: [],
        connection: {
          state: "auth_required",
          message: "The configured server-side credential was not accepted. No account goals were loaded; saved goals remain unavailable in review mode.",
          checkedAt,
        },
      };
    }

    if (!response.ok) {
      return {
        goals: [],
        connection: {
          state: "unavailable",
          message: `The Neuron Goals API returned ${response.status}. No saved goals are shown while the response is unavailable.`,
          checkedAt,
        },
      };
    }

    const payload: unknown = await response.json();
    const goals = parseGoalsPayload(payload);
    if (goals === null) {
      return {
        goals: [],
        connection: {
          state: "unavailable",
          message: "The Neuron Goals API returned an unexpected response. No saved goals are shown until the response is corrected.",
          checkedAt,
        },
      };
    }

    if (goals.length === 0) {
      return {
        goals,
        connection: {
          state: "empty",
          message: "The Neuron Goals API is connected, but this account has no saved goals yet.",
          checkedAt,
        },
      };
    }

    return {
      goals,
      connection: {
        state: "connected",
        message: `${goals.length} saved ${goals.length === 1 ? "goal" : "goals"} from the Neuron API.`,
        checkedAt,
      },
    };
  } catch {
    return {
      goals: [],
      connection: {
        state: "unavailable",
        message: "The Neuron Goals API is unavailable. No saved goals are shown while the service is unavailable.",
        checkedAt,
      },
    };
  }
}

/**
 * Read a deliberately small account-owned planning snapshot. The workspace
 * makes one bounded list request and then bounded nested session reads; it
 * never constructs a calendar from sample workouts or invents a plan when
 * authenticated data cannot be verified.
 */
export async function getTrainingPlansForWorkspace(): Promise<TrainingPlansApiResult> {
  const checkedAt = new Date().toISOString();
  const configuration = apiConfigurationFromEnvironment();

  if (!configuration.ok) {
    return {
      plans: [],
      connection: {
        state: "configuration",
        message: `${configuration.message} Saved training plans are unavailable in sample review mode.`,
        checkedAt,
      },
    };
  }

  try {
    const planResponse = await fetch(
      `${configuration.endpoint}/v1/training-plans?limit=${TRAINING_PLAN_LIST_LIMIT}`,
      {
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${configuration.bearerToken}`,
        },
      },
    );

    if (planResponse.status === 401 || planResponse.status === 403) {
      return {
        plans: [],
        connection: {
          state: "auth_required",
          message: "The configured server-side credential was not accepted. No account training plans were loaded in review mode.",
          checkedAt,
        },
      };
    }
    if (!planResponse.ok) {
      return {
        plans: [],
        connection: {
          state: "unavailable",
          message: `The Neuron Training Plans API returned ${planResponse.status}. No saved plan is shown while the response is unavailable.`,
          checkedAt,
        },
      };
    }

    const plans = parseTrainingPlansPayload(await planResponse.json());
    if (plans === null) {
      return {
        plans: [],
        connection: {
          state: "unavailable",
          message: "The Neuron Training Plans API returned an unexpected response. No saved plan is shown until the response is corrected.",
          checkedAt,
        },
      };
    }
    if (plans.length === 0) {
      return {
        plans: [],
        connection: {
          state: "empty",
          message: "The Neuron Training Plans API is connected, but this account has no saved plans yet.",
          checkedAt,
        },
      };
    }

    const plansWithSessions = await Promise.all(plans.map(async (plan) => {
      const sessionsResponse = await fetch(
        `${configuration.endpoint}/v1/training-plans/${encodeURIComponent(plan.id)}/sessions?limit=${PLANNED_SESSION_LIST_LIMIT}`,
        {
          cache: "no-store",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${configuration.bearerToken}`,
          },
        },
      );
      if (sessionsResponse.status === 401 || sessionsResponse.status === 403) {
        throw new PlanningFetchError(
          "auth_required",
          "The configured server-side credential was not accepted while reading plan sessions. No saved plan is shown in review mode.",
        );
      }
      if (!sessionsResponse.ok) {
        throw new PlanningFetchError(
          "unavailable",
          `The Neuron Training Plan Sessions API returned ${sessionsResponse.status}. No saved plan is shown while the response is unavailable.`,
        );
      }
      const sessions = parsePlannedSessionsPayload(await sessionsResponse.json(), plan.id);
      if (sessions === null) {
        throw new PlanningFetchError(
          "unavailable",
          "The Neuron Training Plan Sessions API returned an unexpected response. No saved plan is shown until the response is corrected.",
        );
      }
      return {
        ...plan,
        sessions: [...sessions].sort((left, right) => Date.parse(left.scheduled_at) - Date.parse(right.scheduled_at)),
      };
    }));

    return {
      plans: plansWithSessions,
      connection: {
        state: "connected",
        message: `${plansWithSessions.length} saved ${plansWithSessions.length === 1 ? "plan" : "plans"} and their bounded session calendars from the Neuron API.`,
        checkedAt,
      },
    };
  } catch (error) {
    const planningError = error instanceof PlanningFetchError ? error : null;
    return {
      plans: [],
      connection: {
        state: planningError?.connectionState ?? "unavailable",
        message: planningError?.message ?? "The Neuron Training Plans API is unavailable. No saved plan is shown while the service is unavailable.",
        checkedAt,
      },
    };
  }
}
