import {
  decideNativeResume,
  needsNativePauseReconciliationBeforeResume,
} from "../src/domain/native-resume-decision";

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function main(): void {
  equal(decideNativeResume("local-a", null), "start", "a permission-blocked local workout can start later");
  equal(decideNativeResume("local-a", { sessionId: "local-a" }), "resume", "the matching active native session resumes");
  equal(decideNativeResume("local-a", { sessionId: "other" }), "conflict", "a different active native session is never overwritten");
  equal(
    decideNativeResume("local-a", { stoppedSessionId: "local-a" }),
    "terminal",
    "a notification-stopped session must Finish rather than reopen",
  );
  equal(
    needsNativePauseReconciliationBeforeResume(
      "local-a",
      { sessionId: "local-a", phase: "recovery_required", recoveryRequired: true },
    ),
    true,
    "a failed native Start is reconciled at Android's recovery boundary before Resume closes its ledger",
  );
  equal(
    needsNativePauseReconciliationBeforeResume(
      "local-a",
      { sessionId: "local-a", phase: "recording" },
    ),
    false,
    "a healthy matching recorder has no open native pause boundary to repair",
  );
  equal(
    needsNativePauseReconciliationBeforeResume(
      "local-a",
      { sessionId: "other", phase: "paused" },
    ),
    false,
    "a foreign checkpoint cannot change the local workout's timing",
  );
  console.log("7 native resume decision tests passed");
}

main();
