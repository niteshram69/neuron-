/**
 * A post-workout, person-reported exertion rating. This is deliberately kept
 * separate from GPS-derived load and any physiological measure: Neuron never
 * turns a self-report into heart rate, recovery, readiness, or medical advice.
 */
export const MIN_PERCEIVED_EXERTION = 1;
export const MAX_PERCEIVED_EXERTION = 10;

export type PerceivedExertion = number;

export function normalizePerceivedExertion(value: unknown): PerceivedExertion | undefined {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < MIN_PERCEIVED_EXERTION ||
    value > MAX_PERCEIVED_EXERTION
  ) {
    return undefined;
  }
  return value;
}

export function requirePerceivedExertion(value: unknown): PerceivedExertion {
  const normalized = normalizePerceivedExertion(value);
  if (normalized === undefined) {
    throw new RangeError(
      `Perceived exertion must be a whole number from ${MIN_PERCEIVED_EXERTION} to ${MAX_PERCEIVED_EXERTION}.`,
    );
  }
  return normalized;
}

/** Plain-language labels for an explicitly reported session feeling. */
export function perceivedExertionLabel(value: unknown): string | null {
  const rating = normalizePerceivedExertion(value);
  if (rating === undefined) return null;
  if (rating <= 2) return "very easy";
  if (rating <= 4) return "easy";
  if (rating <= 6) return "moderate";
  if (rating <= 8) return "hard";
  return "very hard";
}
