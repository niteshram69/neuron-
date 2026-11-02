/**
 * A tiny FIFO gate for mutations against one local data store.
 *
 * Expo SQLite permits unrelated async work to interleave on a database handle.
 * Keeping the coordination in JavaScript means callers can establish a clear
 * ordering before an exclusive SQLite transaction is opened.
 */
export class SerialOperationGate {
  private tail: Promise<void> = Promise.resolve();

  run<T>(operation: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(operation, operation);
    // A rejected operation must not permanently poison the queue. Its caller
    // still receives the original rejection through `result`.
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/**
 * Process-lifetime fence for UUIDs the person explicitly removed locally.
 *
 * It deliberately retains only opaque workout IDs in memory (never route,
 * metrics, or account data). Once the JavaScript process exits, no queued
 * JavaScript write can survive; native raw buffers have already been removed
 * before the canonical delete commits.
 */
export class AppSessionDeletedWorkoutFence {
  private readonly deletedWorkoutIds = new Set<string>();

  remember(workoutIds: readonly string[]): void {
    for (const workoutId of workoutIds) {
      if (typeof workoutId === "string" && workoutId.length > 0) {
        this.deletedWorkoutIds.add(workoutId);
      }
    }
  }

  has(workoutId: string): boolean {
    return this.deletedWorkoutIds.has(workoutId);
  }
}
