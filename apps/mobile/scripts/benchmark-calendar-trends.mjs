import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";

const output = mkdtempSync(join(tmpdir(), "neuron-trend-benchmark-"));
try {
  const compile = spawnSync(join(process.cwd(), "node_modules/.bin/tsc"), [
    "--ignoreConfig", "src/domain/calendar-trends.ts", "--target", "ES2022", "--module", "commonjs",
    "--skipLibCheck", "--outDir", output,
  ], { stdio: "inherit" });
  if (compile.status !== 0) throw new Error("Trend benchmark compilation failed.");
  const require = createRequire(import.meta.url);
  const { buildCalendarTrends } = require(join(output, "domain/calendar-trends.js"));
  const now = Date.parse("2026-11-01T12:00:00Z");
  const records = Array.from({ length: 100_000 }, (_, index) => ({
    workoutId: `w${index}`, source: "mobile", activityType: "running",
    startedAt: new Date(now - (index % 365) * 86_400_000).toISOString(),
    status: "completed", distanceMeters: 5_000, movingSeconds: 1_800,
  }));
  const samples = []; let result;
  for (let iteration = 0; iteration < 6; iteration++) {
    const start = performance.now();
    result = buildCalendarTrends(records, "month", "running", now, 0);
    const elapsed = performance.now() - start;
    if (iteration > 0) samples.push(elapsed);
  }
  console.log(JSON.stringify({
    environment: `host Node ${process.version}; synthetic metadata; not Android or battery evidence`,
    records: records.length, buckets: result.buckets.length,
    credited: result.buckets.reduce((sum, bucket) => sum + bucket.workoutCount, 0),
    samplesMs: samples, medianMs: [...samples].sort((a, b) => a - b)[2],
  }, null, 2));
} finally { rmSync(output, { recursive: true, force: true }); }
