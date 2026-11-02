import { decideNativeDrainPoint } from "../src/domain/native-drain-decision";

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function main(): void {
  const stalePause = {
    status: "paused" as const,
    nativeLastSequence: 4,
    pausedAtMs: 2_000,
  };
  equal(
    decideNativeDrainPoint(stalePause, { sequence: 5, timestampMs: 1_990 }),
    "append",
    "a final row at the durable pause boundary is copied",
  );
  equal(
    decideNativeDrainPoint(stalePause, { sequence: 6, timestampMs: 2_001 }),
    "defer",
    "a post-resume row waits for native state reconciliation",
  );

  // A batch must stop at the first deferred row. If it continued to sequence
  // seven after sequence six was deferred, canonical high-water state would
  // permanently hide sequence six on the next drain.
  const batch = [
    { sequence: 6, timestampMs: 2_001 },
    { sequence: 7, timestampMs: 2_002 },
  ];
  const attempted: number[] = [];
  for (const point of batch) {
    const decision = decideNativeDrainPoint(stalePause, point);
    if (decision === "defer") break;
    attempted.push(point.sequence);
  }
  equal(attempted.length, 0, "a deferred first row prevents later rows from advancing high-water state");

  const repairedRecording = {
    status: "recording" as const,
    nativeLastSequence: 5,
    pausedAtMs: null,
  };
  equal(
    decideNativeDrainPoint(repairedRecording, { sequence: 6, timestampMs: 2_001 }),
    "append",
    "the same retained row is accepted after recording reconciliation",
  );
  equal(
    decideNativeDrainPoint(repairedRecording, { sequence: 5, timestampMs: 2_000 }),
    "already_consumed",
    "a durable high-water sequence remains idempotent",
  );
  console.log("5 native drain decision tests passed");
}

main();
