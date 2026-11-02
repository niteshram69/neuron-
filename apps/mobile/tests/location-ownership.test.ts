import { locationBelongsToWorkout } from "../src/domain/location-ownership";

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function main(): void {
  equal(locationBelongsToWorkout("workout-a", "workout-a"), true, "a current callback may write its own workout");
  equal(locationBelongsToWorkout("workout-b", "workout-a"), false, "a late old-watch callback cannot write a new workout");
  equal(locationBelongsToWorkout(null, "workout-a"), false, "a completed workout has no current location owner");
  console.log("3 location ownership tests passed");
}

main();
