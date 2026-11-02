import {
  applyNativeClosedPauseLedger,
  nativeClosedPauseMilliseconds,
} from "../src/domain/native-pause-ledger";

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function testCompletedNotificationPauseIsAppliedOnce(): void {
  const afterMissedCycle = applyNativeClosedPauseLedger(
    { pausedDurationSeconds: 3, nativePausedMsApplied: 0 },
    5_200,
  );
  equal(afterMissedCycle.pausedDurationSeconds, 8, "a missed five-second native pause is added");
  equal(afterMissedCycle.nativePausedMsApplied, 5_200, "the exact native watermark is retained");

  const repeatedStatus = applyNativeClosedPauseLedger(afterMissedCycle, 5_200);
  equal(repeatedStatus.pausedDurationSeconds, 8, "repeated state events cannot re-add the interval");
  equal(repeatedStatus.addedPausedSeconds, 0, "a duplicate checkpoint has no delta");
}

function testSubsecondCarryUsesCumulativeFlooring(): void {
  const first = applyNativeClosedPauseLedger(
    { pausedDurationSeconds: 0, nativePausedMsApplied: 900 },
    1_100,
  );
  equal(first.pausedDurationSeconds, 1, "crossing one cumulative second contributes once");
  const second = applyNativeClosedPauseLedger(first, 1_900);
  equal(second.pausedDurationSeconds, 1, "later subsecond growth cannot duplicate that second");
  const third = applyNativeClosedPauseLedger(second, 2_100);
  equal(third.pausedDurationSeconds, 2, "the next cumulative second contributes once");

  const firstShortObservedPause = applyNativeClosedPauseLedger(
    { pausedDurationSeconds: 0, nativePausedMsApplied: 0 },
    600,
  );
  equal(firstShortObservedPause.pausedDurationSeconds, 0, "a first 600ms native pause has no whole second yet");
  const secondShortObservedPause = applyNativeClosedPauseLedger(firstShortObservedPause, 1_200);
  equal(secondShortObservedPause.pausedDurationSeconds, 1, "two observed 600ms pauses carry into one excluded second");
}

function testLegacyAndTerminalSelection(): void {
  const legacy = applyNativeClosedPauseLedger({ pausedDurationSeconds: 11 }, 9_000);
  equal(legacy.pausedDurationSeconds, 11, "old records baseline rather than double-counting unknown history");
  equal(legacy.nativePausedMsApplied, 9_000, "old records gain a durable baseline watermark");
  equal(legacy.initializedLegacyWatermark, true, "legacy baselining is visible to callers");

  equal(
    nativeClosedPauseMilliseconds({ accumulatedPausedMs: 2_000, stoppedAccumulatedPausedMs: 7_000 }, false),
    2_000,
    "active checkpoints use their active ledger",
  );
  equal(
    nativeClosedPauseMilliseconds({ accumulatedPausedMs: 2_000, stoppedAccumulatedPausedMs: 7_000 }, true),
    7_000,
    "terminal checkpoints use their durable terminal ledger",
  );
}

function testObservedResumeAndTerminalRepairDoNotDoubleCount(): void {
  // Normal UI-visible Pause -> Resume already closed its five seconds through
  // the canonical pause anchor. Advancing the watermark means later polls and
  // the terminal handoff cannot add the same native total again.
  const normalResumeThenPoll = applyNativeClosedPauseLedger(
    { pausedDurationSeconds: 5, nativePausedMsApplied: 5_000 },
    5_000,
  );
  equal(normalResumeThenPoll.pausedDurationSeconds, 5, "an observed pause remains counted exactly once after a poll");

  // JS may instead retain an old paused anchor while Android resumes, records,
  // and stops. The terminal total is the only closed-pause fact to add; with a
  // nine-second wall session it leaves four seconds of active time.
  const terminalAfterMissedResume = applyNativeClosedPauseLedger(
    { pausedDurationSeconds: 0, nativePausedMsApplied: 0 },
    5_000,
  );
  equal(terminalAfterMissedResume.pausedDurationSeconds, 5, "terminal reconciliation repairs the missed closed pause");
  equal(9 - terminalAfterMissedResume.pausedDurationSeconds, 4, "the active segment after native resume remains active");
}

function main(): void {
  testCompletedNotificationPauseIsAppliedOnce();
  testSubsecondCarryUsesCumulativeFlooring();
  testLegacyAndTerminalSelection();
  testObservedResumeAndTerminalRepairDoNotDoubleCount();
  console.log("4 native pause ledger tests passed");
}

main();
