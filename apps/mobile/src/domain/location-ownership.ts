/**
 * Every asynchronous GPS source carries the workout UUID that created it.
 * This small guard runs inside the serialized write, where it can reject an
 * old callback after a person finished one workout and began another.
 */
export function locationBelongsToWorkout(
  currentWorkoutId: string | null | undefined,
  locationSessionId: string,
): boolean {
  return typeof currentWorkoutId === "string" && currentWorkoutId.length > 0 &&
    currentWorkoutId === locationSessionId;
}
