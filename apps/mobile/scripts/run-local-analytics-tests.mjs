import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const outputDirectory = mkdtempSync(join(tmpdir(), "neuron-local-analytics-"));
const compiler = join(
  process.cwd(),
  "node_modules",
  ".bin",
  process.platform === "win32" ? "tsc.cmd" : "tsc",
);

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    stdio: "inherit",
    env: {
      ...process.env,
      NEURON_WATCH_ARCHIVE_FIXTURE: readFileSync(join(process.cwd(), "../../packages/workout-schemas/fixtures/watch-archive-v1-valid.json"), "utf8"),
      NEURON_WATCH_ARCHIVE_V2_FIXTURE: readFileSync(join(process.cwd(), "../../packages/workout-schemas/fixtures/watch-archive-v2-valid.json"), "utf8"),
    },
  });

  if (result.error) throw result.error;
  return result.status === 0;
}

try {
  const compiled = run(compiler, [
    "--project",
    "tsconfig.analytics-tests.json",
    "--outDir",
    outputDirectory,
  ]);

  if (!compiled) {
    process.exitCode = 1;
  } else {
    const testFiles = [
      "phone-workout-player.test.js",
      "local-gear-and-trends.test.js",
      "watch-archive.test.js",
      "activity-tags.test.js",
      "companion-sync-contract.test.js",
      "gpx-export.test.js",
      "local-gpx-sharing.test.js",
      "local-analytics.test.js",
      "local-challenges.test.js",
      "local-goals.test.js",
      "location-ownership.test.js",
      "local-route-sketch.test.js",
      "route-map.test.js",
      "native-drain-decision.test.js",
      "native-pause-ledger.test.js",
      "native-resume-decision.test.js",
      "perceived-exertion.test.js",
      "route-privacy.test.js",
      "structured-workout-outline-templates.test.js",
      "structured-workouts.test.js",
      "training-calendar.test.js",
      "workout-mutation-gate.test.js",
    ];
    if (!testFiles.every((testFile) => run(process.execPath, [join(outputDirectory, "tests", testFile)]))) {
      process.exitCode = 1;
    }
  }
} finally {
  rmSync(outputDirectory, { recursive: true, force: true });
}
