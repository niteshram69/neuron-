import { AppSessionDeletedWorkoutFence, SerialOperationGate } from "../src/data/serial-operation-gate";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

async function testSerialOrdering(): Promise<void> {
  const gate = new SerialOperationGate();
  const events: string[] = [];
  let releaseFirst: (() => void) | undefined;
  const firstMayFinish = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const first = gate.run(async () => {
    events.push("first:start");
    await firstMayFinish;
    events.push("first:finish");
  });
  const second = gate.run(async () => {
    events.push("second:start");
    events.push("second:finish");
  });

  await Promise.resolve();
  equal(events.join(","), "first:start", "the next mutation waits for the active mutation");
  assert(releaseFirst, "the first mutation exposes its completion latch");
  releaseFirst();
  await Promise.all([first, second]);
  equal(
    events.join(","),
    "first:start,first:finish,second:start,second:finish",
    "mutations retain FIFO completion order",
  );
}

async function testFailureDoesNotPoisonQueue(): Promise<void> {
  const gate = new SerialOperationGate();
  await gate.run(() => {
    throw new Error("expected test failure");
  }).then(
    () => {
      throw new Error("a failed mutation must reject its own caller");
    },
    () => undefined,
  );
  const recovered = await gate.run(() => "next mutation ran");
  equal(recovered, "next mutation ran", "a rejected mutation cannot block later cleanup or saves");
}

function testDeletionFence(): void {
  const fence = new AppSessionDeletedWorkoutFence();
  fence.remember(["deleted-workout", "", "deleted-workout"]);
  assert(fence.has("deleted-workout"), "the selected deleted UUID is fenced");
  assert(!fence.has("active-workout"), "unselected active UUIDs are never fenced");
}

async function main(): Promise<void> {
  await testSerialOrdering();
  await testFailureDoesNotPoisonQueue();
  testDeletionFence();
  console.log("3 workout mutation coordination tests passed");
}

void main().catch((error: unknown) => {
  // Throwing from the rejection keeps this dependency-free test compatible
  // with the mobile TypeScript config (which deliberately has no Node types).
  throw error;
});
