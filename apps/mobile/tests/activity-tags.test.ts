import {
  ACTIVITY_TAGS_LIMITATION,
  MAX_ACTIVITY_TAG_LENGTH,
  MAX_ACTIVITY_TAGS_PER_ACTIVITY,
  addActivityTag,
  hasActivityTag,
  normalizeActivityTag,
  normalizeActivityTagSet,
  removeActivityTag,
  requireActivityTag,
  requireActivityTagSet,
  validateActivityTag,
  validateActivityTagSet,
} from "../src/domain/activity-tags";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equal<T>(actual: T, expected: T, message: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${message}. Expected ${String(expected)}, received ${String(actual)}.`);
  }
}

function same<T>(actual: readonly T[], expected: readonly T[], message: string): void {
  equal(actual.join("\u0000"), expected.join("\u0000"), message);
}

function throws(action: () => unknown, expectedType: typeof Error, message: string): void {
  try {
    action();
  } catch (error) {
    assert(error instanceof expectedType, `${message}: unexpected error type`);
    return;
  }
  throw new Error(`${message}: expected an error`);
}

const tests: Array<readonly [string, () => void]> = [
  ["normalizes owner text into one deterministic descriptive representation", () => {
    equal(normalizeActivityTag("  MORNING\u00a0Trail—Run  "), "morning trail-run", "case, whitespace, and dash normalize");
    equal(normalizeActivityTag("L'été"), "l'été", "Unicode letters and apostrophes remain usable");
    equal(normalizeActivityTag("नदी दौड़"), "नदी दौड़", "Indic text remains usable as descriptive owner text");
    equal(normalizeActivityTag("cafe\u0301"), "café", "Unicode composition is canonical");
  }],
  ["rejects malformed, ambiguous, unsafe, and oversized tag text", () => {
    const tooLong = "a".repeat(MAX_ACTIVITY_TAG_LENGTH + 1);
    equal(validateActivityTag(" ")[0]?.code, "empty", "blank input is rejected");
    equal(validateActivityTag("line\nbreak")[0]?.code, "control_character", "line breaks are rejected rather than collapsed");
    equal(validateActivityTag("line\u2028break")[0]?.code, "control_character", "Unicode line separators are rejected rather than collapsed");
    equal(validateActivityTag("trail/run")[0]?.code, "unsupported_character", "free-form punctuation is not a stable tag grammar");
    equal(validateActivityTag("-trail")[0]?.code, "invalid_separator", "tags cannot begin with punctuation");
    equal(validateActivityTag("trail--run")[0]?.code, "invalid_separator", "repeated separators are rejected");
    equal(validateActivityTag(tooLong)[0]?.code, "too_long", "tag length has a conservative upper bound");
    equal(normalizeActivityTag("emoji 🏃"), undefined, "unsupported symbols never become a partial tag");
    throws(() => requireActivityTag(42), TypeError, "non-text tag input is rejected explicitly");
    throws(() => requireActivityTag(" "), RangeError, "invalid text throws a range error for save paths");
  }],
  ["validates set shape, normalized duplicates, and bounded cardinality", () => {
    equal(validateActivityTagSet("morning")[0]?.code, "not_array", "a tag set must be an array");
    equal(validateActivityTagSet(["Morning", " morning "])[0]?.code, "duplicate_tag", "canonical duplicates are rejected");
    const tooMany = Array.from({ length: MAX_ACTIVITY_TAGS_PER_ACTIVITY + 1 }, (_, index) => `tag${index}`);
    equal(validateActivityTagSet(tooMany)[0]?.code, "too_many_tags", "tag count is bounded before persistence");
    const sparse = new Array<string>(1);
    equal(validateActivityTagSet(sparse)[0]?.code, "invalid_tag", "a sparse array hole is rejected as a missing tag");
    equal(normalizeActivityTagSet(sparse), undefined, "a sparse array cannot become a partial tag set");
    const invalid = validateActivityTagSet(["park", "trail/run"]);
    equal(invalid[0]?.code, "invalid_tag", "invalid member text is visible to a local editor");
    equal(invalid[0]?.tagIndex, 1, "invalid member retains its original input index");
    equal(invalid[0]?.tagIssues?.[0]?.code, "unsupported_character", "nested tag issue remains precise");
  }],
  ["creates immutable, sorted canonical tag sets without accepting partial input", () => {
    const tags = normalizeActivityTagSet(["Zebra", "  after work ", "Café"]);
    assert(tags, "valid local tags normalize into a set");
    same(tags, ["after work", "café", "zebra"], "set ordering does not depend on entry order or device locale");
    assert(Object.isFrozen(tags), "canonical tag set is immutable at its public boundary");
    equal(normalizeActivityTagSet(["park", " park "]), undefined, "duplicate input cannot save a partial set");
    equal(normalizeActivityTagSet(["park", "trail/run"]), undefined, "invalid input cannot save its valid subset");
    throws(() => requireActivityTagSet(["park", " park "]), RangeError, "strict save helper rejects duplicate normalized tags");
  }],
  ["applies deterministic, idempotent tag-set mutations", () => {
    const initial = requireActivityTagSet(["Morning", "Trail"]);
    const added = addActivityTag(initial, " after work ");
    same(added, ["after work", "morning", "trail"], "add always returns canonical sorted order");
    const again = addActivityTag(added, "TRAIL");
    same(again, added, "adding an existing canonical tag is idempotent");
    assert(hasActivityTag(again, " trail "), "membership normalizes its lookup input");
    const removed = removeActivityTag(again, "MORNING");
    same(removed, ["after work", "trail"], "remove uses canonical identity");
    const absent = removeActivityTag(removed, "weekend");
    same(absent, removed, "removing an absent valid tag is idempotent");
    const full = requireActivityTagSet(Array.from({ length: MAX_ACTIVITY_TAGS_PER_ACTIVITY }, (_, index) => `tag${index}`));
    throws(() => addActivityTag(full, "one-more"), RangeError, "add enforces the same conservative set limit");
  }],
  ["keeps tag semantics explicitly non-physiological and non-prescriptive", () => {
    assert(ACTIVITY_TAGS_LIMITATION.includes("private"), "private metadata boundary remains explicit");
    assert(ACTIVITY_TAGS_LIMITATION.includes("owner-authored"), "provenance remains explicit");
    assert(ACTIVITY_TAGS_LIMITATION.includes("analytics"), "limitation rules out inferred analytics");
    assert(ACTIVITY_TAGS_LIMITATION.includes("health"), "limitation rules out health claims");
    assert(ACTIVITY_TAGS_LIMITATION.includes("performance"), "limitation rules out performance claims");
    assert(ACTIVITY_TAGS_LIMITATION.includes("coaching") && ACTIVITY_TAGS_LIMITATION.includes("advice"), "limitation rules out prescriptive meaning");
  }],
];

let failures = 0;
for (const [name, test] of tests) {
  try {
    test();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`FAIL ${name}: ${message}`);
  }
}

if (failures > 0) {
  throw new Error(`${failures} activity tag regression test${failures === 1 ? "" : "s"} failed.`);
}

console.log(`${tests.length} activity tag tests passed`);
