/**
 * Local, owner-authored labels for an activity. Tags are descriptive metadata:
 * this module never interprets them as a performance classification, health
 * measure, recommendation, recovery/readiness signal, or medical statement.
 *
 * A canonical tag is NFC-normalized, lowercase, has collapsed whitespace, and
 * uses only word characters with small, readable in-word separators. Keeping
 * that representation stable makes duplicate detection and local persistence
 * deterministic without a server-owned taxonomy.
 */

export const MAX_ACTIVITY_TAG_LENGTH = 32;
export const MAX_ACTIVITY_TAGS_PER_ACTIVITY = 8;

export const ACTIVITY_TAGS_LIMITATION =
  "Activity tags are private, owner-authored descriptive metadata. They are not used to infer analytics, health, fitness, recovery, readiness, injury risk, or performance, and they do not provide coaching or medical advice." as const;

/** A normalized local tag. Call `normalizeActivityTag` or `requireActivityTag` before saving one. */
export type ActivityTag = string;
export type ActivityTagSet = readonly ActivityTag[];

export type ActivityTagValidationIssueCode =
  | "not_string"
  | "malformed_unicode"
  | "control_character"
  | "empty"
  | "too_long"
  | "unsupported_character"
  | "invalid_separator";

export type ActivityTagValidationIssue = {
  code: ActivityTagValidationIssueCode;
  message: string;
};

export type ActivityTagSetValidationIssueCode =
  | "not_array"
  | "too_many_tags"
  | "invalid_tag"
  | "duplicate_tag";

export type ActivityTagSetValidationIssue = {
  code: ActivityTagSetValidationIssueCode;
  message: string;
  /** Original array index when an issue belongs to one attempted tag. */
  tagIndex?: number;
  /** Validation detail for an invalid attempted tag. */
  tagIssues?: readonly ActivityTagValidationIssue[];
};

const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/u;
const WHITE_SPACE = /\s+/gu;
const DASH_VARIANTS = /[\u2010-\u2015\u2212]/gu;
const APOSTROPHE_VARIANTS = /[\u2018\u2019\u02BC]/gu;
const WORD_CHARACTER = /[\p{L}\p{N}\p{M}]/u;
const TAG_GRAMMAR = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['-][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*(?: [\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['-][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*)*$/u;

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xD800 && codeUnit <= 0xDBFF) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xDC00 || next > 0xDFFF) return true;
      index += 1;
    } else if (codeUnit >= 0xDC00 && codeUnit <= 0xDFFF) {
      return true;
    }
  }
  return false;
}

function normalizedCandidate(value: string): string {
  return value
    .normalize("NFC")
    .replace(DASH_VARIANTS, "-")
    .replace(APOSTROPHE_VARIANTS, "'")
    .trim()
    .replace(WHITE_SPACE, " ")
    .toLowerCase();
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function tagValidation(value: unknown): {
  normalized?: ActivityTag;
  issues: readonly ActivityTagValidationIssue[];
} {
  if (typeof value !== "string") {
    return {
      issues: [{ code: "not_string", message: "An activity tag must be text." }],
    };
  }
  if (hasUnpairedSurrogate(value)) {
    return {
      issues: [{ code: "malformed_unicode", message: "An activity tag cannot contain malformed Unicode text." }],
    };
  }
  if (CONTROL_CHARACTER.test(value)) {
    return {
      issues: [{ code: "control_character", message: "An activity tag cannot contain control characters or line breaks." }],
    };
  }

  const normalized = normalizedCandidate(value);
  if (!normalized) {
    return {
      issues: [{ code: "empty", message: "An activity tag must contain text." }],
    };
  }
  if (codePointLength(normalized) > MAX_ACTIVITY_TAG_LENGTH) {
    return {
      issues: [{ code: "too_long", message: `An activity tag may contain at most ${MAX_ACTIVITY_TAG_LENGTH} characters.` }],
    };
  }
  if (!WORD_CHARACTER.test(normalized)) {
    return {
      issues: [{ code: "unsupported_character", message: "An activity tag needs letters or numbers." }],
    };
  }
  if (!TAG_GRAMMAR.test(normalized)) {
    const hasUnsupportedCharacter = Array.from(normalized).some((character) =>
      !(/[\p{L}\p{N}\p{M} '-]/u.test(character)),
    );
    return {
      issues: [{
        code: hasUnsupportedCharacter ? "unsupported_character" : "invalid_separator",
        message: hasUnsupportedCharacter
          ? "An activity tag may use letters, numbers, spaces, hyphens, and apostrophes only."
          : "Spaces, hyphens, and apostrophes must appear between words in an activity tag.",
      }],
    };
  }

  return { normalized, issues: [] };
}

function compareActivityTags(left: ActivityTag, right: ActivityTag): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function frozenTagSet(tags: readonly ActivityTag[]): ActivityTagSet {
  return Object.freeze([...tags].sort(compareActivityTags));
}

/**
 * Returns all repairable validation issues without changing the caller's
 * value. Case, Unicode composition, whitespace, and common dash/apostrophe
 * variants are intentionally canonicalized rather than rejected.
 */
export function validateActivityTag(value: unknown): readonly ActivityTagValidationIssue[] {
  return tagValidation(value).issues;
}

/** Returns a canonical tag, or `undefined` when the supplied text is unsafe or malformed. */
export function normalizeActivityTag(value: unknown): ActivityTag | undefined {
  return tagValidation(value).normalized;
}

/** Throws a precise error instead of silently saving malformed owner input. */
export function requireActivityTag(value: unknown): ActivityTag {
  const result = tagValidation(value);
  if (result.normalized !== undefined) return result.normalized;
  const firstIssue = result.issues[0];
  if (firstIssue?.code === "not_string") throw new TypeError(firstIssue.message);
  throw new RangeError(firstIssue?.message ?? "An activity tag is invalid.");
}

/**
 * Validates a complete local tag set. A set is bounded before persistence and
 * duplicate canonical tags are rejected, rather than silently inventing a
 * winner for conflicting input.
 */
export function validateActivityTagSet(value: unknown): readonly ActivityTagSetValidationIssue[] {
  if (!Array.isArray(value)) {
    return [{ code: "not_array", message: "Activity tags must be provided as an array." }];
  }

  const issues: ActivityTagSetValidationIssue[] = [];
  if (value.length > MAX_ACTIVITY_TAGS_PER_ACTIVITY) {
    issues.push({
      code: "too_many_tags",
      message: `An activity may have at most ${MAX_ACTIVITY_TAGS_PER_ACTIVITY} tags.`,
    });
  }

  const seen = new Set<ActivityTag>();
  // Do not use Array#forEach here: it skips holes in a sparse array, which
  // would otherwise let an undefined label bypass validation and reach local
  // persistence. Every claimed array position must contain a valid tag.
  for (let tagIndex = 0; tagIndex < value.length; tagIndex += 1) {
    const candidate = value[tagIndex];
    const result = tagValidation(candidate);
    if (result.normalized === undefined) {
      issues.push({
        code: "invalid_tag",
        message: "Each activity tag must be valid before the set can be saved.",
        tagIndex,
        tagIssues: result.issues,
      });
      continue;
    }
    if (seen.has(result.normalized)) {
      issues.push({
        code: "duplicate_tag",
        message: "Activity tags must be unique after normalization.",
        tagIndex,
      });
      continue;
    }
    seen.add(result.normalized);
  }
  return issues;
}

/**
 * Produces an immutable, canonical, lexically sorted tag set. It
 * returns `undefined` for any invalid input so a caller cannot accidentally
 * persist a partial set.
 */
export function normalizeActivityTagSet(value: unknown): ActivityTagSet | undefined {
  if (validateActivityTagSet(value).length > 0 || !Array.isArray(value)) return undefined;
  return frozenTagSet(value.map((candidate) => requireActivityTag(candidate)));
}

/** Throws instead of replacing an invalid tag set with an empty or partial one. */
export function requireActivityTagSet(value: unknown): ActivityTagSet {
  const issues = validateActivityTagSet(value);
  if (issues.length === 0) {
    const normalized = normalizeActivityTagSet(value);
    if (normalized) return normalized;
  }
  const firstIssue = issues[0];
  if (firstIssue?.code === "not_array") throw new TypeError(firstIssue.message);
  throw new RangeError(firstIssue?.message ?? "Activity tags are invalid.");
}

/** Adds one owner-authored label, preserving a deterministic set order. Adding an existing tag is idempotent. */
export function addActivityTag(tags: unknown, tag: unknown): ActivityTagSet {
  const current = requireActivityTagSet(tags);
  const normalizedTag = requireActivityTag(tag);
  if (current.includes(normalizedTag)) return current;
  if (current.length >= MAX_ACTIVITY_TAGS_PER_ACTIVITY) {
    throw new RangeError(`An activity may have at most ${MAX_ACTIVITY_TAGS_PER_ACTIVITY} tags.`);
  }
  return frozenTagSet([...current, normalizedTag]);
}

/** Removes one normalized label when present; removing an absent valid tag is idempotent. */
export function removeActivityTag(tags: unknown, tag: unknown): ActivityTagSet {
  const current = requireActivityTagSet(tags);
  const normalizedTag = requireActivityTag(tag);
  if (!current.includes(normalizedTag)) return current;
  return frozenTagSet(current.filter((candidate) => candidate !== normalizedTag));
}

/** Tests membership using the same normalization and validation as every mutation. */
export function hasActivityTag(tags: unknown, tag: unknown): boolean {
  return requireActivityTagSet(tags).includes(requireActivityTag(tag));
}
