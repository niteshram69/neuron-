import {
  MAX_PERCEIVED_EXERTION,
  MIN_PERCEIVED_EXERTION,
  normalizePerceivedExertion,
  perceivedExertionLabel,
  requirePerceivedExertion,
} from "../src/domain/perceived-exertion";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function throws(callback: () => void, message: string): void {
  try {
    callback();
  } catch {
    return;
  }
  throw new Error(message);
}

equal(normalizePerceivedExertion(MIN_PERCEIVED_EXERTION), 1, "lowest valid rating is preserved");
equal(normalizePerceivedExertion(MAX_PERCEIVED_EXERTION), 10, "highest valid rating is preserved");
assert(normalizePerceivedExertion(0) === undefined, "zero cannot become a rating");
assert(normalizePerceivedExertion(10.5) === undefined, "fractional input cannot become a rating");
assert(normalizePerceivedExertion("7") === undefined, "strings cannot become a rating");
equal(perceivedExertionLabel(1), "very easy", "low rating has a clear label");
equal(perceivedExertionLabel(5), "moderate", "middle rating has a clear label");
equal(perceivedExertionLabel(9), "very hard", "high rating has a clear label");
throws(() => requirePerceivedExertion(11), "invalid persisted input should be rejected by writers");

console.log("1 perceived exertion contract test passed");
