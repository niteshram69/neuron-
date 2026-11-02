import Workspace from "../components/workspace";
import {
  getGoalsForWorkspace,
  getTrainingPlansForWorkspace,
  getWorkoutsForWorkspace,
} from "../lib/neuron-api";
import { createWorkspaceSeed } from "../lib/workspace";

export const dynamic = "force-dynamic";

/**
 * The workspace deliberately renders even when the development API is absent.
 * Each authenticated read returns an explicit connection state. That lets the
 * client distinguish a real empty account from sample review, and avoids
 * simulating saved goals when their endpoint cannot be reached.
 */
export default async function Page() {
  const [apiResult, goalResult, trainingPlanResult] = await Promise.all([
    getWorkoutsForWorkspace(),
    getGoalsForWorkspace(),
    getTrainingPlansForWorkspace(),
  ]);
  const seed = createWorkspaceSeed(apiResult, goalResult, trainingPlanResult);

  return <Workspace {...seed} />;
}
