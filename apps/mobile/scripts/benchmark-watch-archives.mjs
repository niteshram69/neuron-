// Reproducible host benchmark, not a phone frame-time or battery-life claim.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";

const output = mkdtempSync(join(tmpdir(), "neuron-archive-benchmark-"));
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
function measure(work, repeats = 7) {
  work(); work();
  const times = [];
  for (let i = 0; i < repeats; i++) {
    const start = performance.now(); work(); times.push(performance.now() - start);
  }
  return Number(median(times).toFixed(2));
}
try {
  const compile = spawnSync(join(process.cwd(), "node_modules/.bin/tsc"), ["--project", "tsconfig.analytics-tests.json", "--outDir", output], { stdio: "inherit" });
  if (compile.status !== 0) throw new Error("Benchmark compilation failed");
  const domain = createRequire(import.meta.url)(join(output, "src/domain/watch-archive.js"));
  const results = [];
  for (const count of [10_000, 100_000]) {
    const archive = {
      format: "neuron.watch-archive", version: 1,
      source: { deviceId: "synthetic-benchmark", platform: "wear-os", appId: "com.neuron.fitness.preview" },
      session: { id: "synthetic-benchmark", activity: "running", state: "completed", startedAtMs: 1762000000000,
        endedAtMs: 1762000000000 + count * 500, activeMillis: count * 500, distanceMeters: null, steps: null,
        caloriesKcal: null, elevationMeters: null, gpsEnabled: false },
      streams: [{ metric: "heart_rate_bpm", unit: "bpm", samples: Array.from({ length: count }, (_, i) => ({
        atMs: 1762000000000 + i * 500, sourceTimeMs: i * 500, value: 80 + i % 70, quality: "unclassified",
      })) }],
    };
    const stream = archive.streams[0];
    const legacyImport = () => domain.parseWatchArchive(domain.canonicalWatchArchive(archive));
    const preparedImport = () => domain.prepareWatchArchive(archive);
    const oldPlotSelection = () => {
      const step = Math.max(1, Math.ceil(count / 80));
      return stream.samples.filter((_, i) => i % step === 0 || i === count - 1);
    };
    const points = domain.sampleWatchStream(stream);
    if (points.length !== 80 || points[0] !== stream.samples[0] || points[79] !== stream.samples[count - 1]) throw new Error("Preview selection changed endpoints");
    results.push({ samples: count, jsonBytes: Buffer.byteLength(JSON.stringify(archive)),
      legacyDoubleValidationMedianMs: measure(legacyImport), preparedSingleValidationMedianMs: measure(preparedImport),
      legacyPlotSelectionMedianMs: measure(oldPlotSelection, 31), boundedPlotSelectionMedianMs: measure(() => domain.sampleWatchStream(stream), 31),
      oldPlotSourceVisitsPerRender: count, newPlotSourceVisitsOnStreamChange: 80,
      plottedDots: points.length });
  }
  console.log(JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version, method: "2 warm-ups; 7 import / 31 plot measured runs; median; synthetic data; host only", results }, null, 2));
} finally { rmSync(output, { recursive: true, force: true }); }
