import { createPhoneWorkoutPlan, phonePlayerDuration, phoneStageTarget } from "../src/domain/phone-workout-player";
import { createLocalStructuredWorkoutOutline } from "../src/domain/structured-workout-outline-templates";
import type { StageTargetDraft } from "../src/domain/phone-workout-player";

function assert(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
function equal(actual: unknown, expected: unknown, message: string) { assert(Object.is(actual, expected), `${message}: ${String(actual)} !== ${String(expected)}`); }
function throws(action: () => unknown) { let threw = false; try { action(); } catch { threw = true; } assert(threw, "Expected validation rejection"); }
const outline = () => createLocalStructuredWorkoutOutline({ id: "owner-outline", activityType: "running", outlineKind: "intervals" });
const tests: [string, () => void][] = [
  ["copies explicit targets into a fresh execution without mutating the saved outline", () => {
    const saved = outline(); const original = JSON.stringify(saved);
    const plan = createPhoneWorkoutPlan(saved, "new-revision", {
      [saved.stages[0].id]: { rule: "duration", value: "30" },
      [saved.stages[1].id]: { rule: "distance", value: "400" },
    });
    equal(plan.stages[0].durationMs, 30_000, "seconds become milliseconds");
    equal(plan.stages[0].distanceMeters, null, "time stage has no hidden distance");
    equal(plan.stages[1].distanceMeters, 400, "distance stays metres");
    equal(plan.stages[2].rule, "manual", "unspecified target stays manual");
    equal(plan.revisionId, "new-revision", "fresh identity");
    equal(plan.outlineId, saved.id, "source provenance");
    equal(JSON.stringify(saved), original, "source not mutated");
    saved.stages[0].title = "Changed later";
    assert(plan.stages[0].title !== saved.stages[0].title, "execution owns its stage copy");
  }],
  ["manual stages discard stale input and carry no automatic target", () => {
    const saved = outline();
    const plan = createPhoneWorkoutPlan(saved, "revision", { [saved.stages[0].id]: { rule: "manual", value: "999" } });
    equal(plan.stages[0].durationMs, null, "no time target"); equal(plan.stages[0].distanceMeters, null, "no distance target");
    equal(phoneStageTarget(plan.stages[0]), "Manual advance", "review communicates manual rule");
  }],
  ["rejects fractional, missing, ambiguous and out-of-range owner targets", () => {
    const saved = outline();
    for (const value of ["", "0", "-1", "1.5", "1e3", "0x10", "Infinity", "21601"]) {
      throws(() => createPhoneWorkoutPlan(saved, "revision", { [saved.stages[0].id]: { rule: "duration", value } }));
    }
    throws(() => createPhoneWorkoutPlan(saved, "revision", { [saved.stages[0].id]: { rule: "distance", value: "100001" } }));
    equal(createPhoneWorkoutPlan(saved, "revision", { [saved.stages[0].id]: { rule: "duration", value: "21600" } }).stages[0].durationMs, 21_600_000, "upper boundary allowed");
  }],
  ["rejects duplicate stage identities and timed targets over one day", () => {
    const saved = outline(); const drafts: Record<string, StageTargetDraft> = {};
    for (const s of saved.stages) drafts[s.id] = { rule: "duration", value: "21600" };
    throws(() => createPhoneWorkoutPlan(saved, "revision", drafts));
    saved.stages[1].id = saved.stages[0].id;
    throws(() => createPhoneWorkoutPlan(saved, "revision", {}));
  }],
  ["rejects blank revisions and invalid or oversized outline identity", () => {
    throws(() => createPhoneWorkoutPlan(outline(), " ", {}));
    const long = outline(); long.title = "x".repeat(161);
    throws(() => createPhoneWorkoutPlan(long, "revision", {}));
    const bad = outline(); bad.stages[0].title = " ";
    throws(() => createPhoneWorkoutPlan(bad, "revision", {}));
  }],
  ["review keeps time and distance units explicit", () => {
    const saved = outline();
    const plan = createPhoneWorkoutPlan(saved, "revision", { [saved.stages[0].id]: { rule: "duration", value: "65" }, [saved.stages[1].id]: { rule: "distance", value: "1000" } });
    equal(phoneStageTarget(plan.stages[0]), "1:05 time", "time review");
    equal(phoneStageTarget(plan.stages[1]), "1000 m distance", "distance review");
    equal(phonePlayerDuration(-1), "0:00", "no negative elapsed time");
  }],
];
for (const [name, test] of tests) { test(); console.log(`PASS ${name}`); }
console.log(`${tests.length} phone workout plan tests passed`);
