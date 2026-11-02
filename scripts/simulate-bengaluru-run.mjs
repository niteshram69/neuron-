#!/usr/bin/env node
/** External QA GPS replay. Never imported by the Android application. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const exec = promisify(execFile);
const args = new Set(process.argv.slice(2));
const serial = process.env.ANDROID_SERIAL ?? "emulator-5556";
const adb = process.env.ADB ?? "/home/niteshram/Android/Sdk/platform-tools/adb";
const earthRadius = 6_371_000;
const center = { latitude: 12.9769, longitude: 77.5929 };
const distanceM = 5_050;
const segments = args.has("--fast") ? 112 : 170;
const fromArgument = process.argv.slice(2).find((arg) => arg.startsWith("--from="));
const fromSegment = fromArgument ? Number(fromArgument.slice(7)) : 0;
if (!Number.isInteger(fromSegment) || fromSegment < 0 || fromSegment >= segments) {
  throw new Error("--from must be a route segment index within this replay's range.");
}
const radius = distanceM / (2 * segments * Math.sin(Math.PI / segments));
const intervalMs = 5_100;

// Synthetic geometric loop near Cubbon Park. It is NOT a checked walking route.
const points = Array.from({ length: segments + 1 }, (_, index) => {
  const angle = index * 2 * Math.PI / segments;
  const latitude = center.latitude + radius * Math.cos(angle) / earthRadius * 180 / Math.PI;
  const longitude = center.longitude + radius * Math.sin(angle) /
    (earthRadius * Math.cos(center.latitude * Math.PI / 180)) * 180 / Math.PI;
  return { latitude, longitude };
});

const haversine = (a, b) => {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) *
    Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadius * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};
const actualDistance = points.slice(1).reduce((sum, point, i) => sum + haversine(points[i], point), 0);
console.log(JSON.stringify({
  kind: "synthetic_bengaluru_qa_route", serial, points: points.length,
  distanceM: Math.round(actualDistance), intervalMs,
  replayDurationSeconds: intervalMs * segments / 1000,
  fromSegment, remainingReplaySeconds: intervalMs * (segments - fromSegment) / 1000,
  acceleratedTest: true, roadVerified: false,
}));

if (!args.has("--play") && !args.has("--prime")) {
  console.log("Dry run. Use --prime before tapping Run, then --play after recording starts. --fast uses a ~9.5-minute accelerated replay.");
  process.exit(0);
}
if (!/^emulator-\d+$/.test(serial)) throw new Error("Only Android emulator targets are allowed.");
const { stdout: avdName } = await exec(adb, ["-s", serial, "emu", "avd", "name"]);
if (avdName.split(/\r?\n/)[0] !== "neuron_qa_api_35") {
  throw new Error("Replay is restricted to the separate neuron_qa_api_35 test AVD.");
}
async function sendPoint(point) {
  const { stdout } = await exec(adb, ["-s", serial, "emu", "geo", "fix",
    point.longitude.toFixed(7), point.latitude.toFixed(7)], { timeout: 10_000 });
  if (!/^OK\s*$/m.test(stdout)) throw new Error(`Emulator did not acknowledge GPS point: ${stdout.trim()}`);
}
await sendPoint(points[fromSegment]);
if (args.has("--prime")) {
  console.log(fromSegment === 0
    ? "Initial Bengaluru coordinate sent. Start Run in Neuron, then replay with --play."
    : `Route coordinate ${fromSegment} sent. Explicitly resume the matching saved workout, then replay with the same --from value.`);
  process.exit(0);
}
console.log("GPS replay started. Finish the workout in Neuron after replay completes.");
for (let i = fromSegment + 1; i < points.length; i += 1) {
  // Real delays preserve Android's actual timestamps; no fake elapsed-time API.
  await delay(intervalMs);
  await sendPoint(points[i]);
  if (i % 10 === 0 || i === segments) console.log(`${i}/${segments} segments · ${(actualDistance * i / segments / 1000).toFixed(2)} km sent`);
}
console.log("Replay complete. Wait for the app's native-buffer drain, then tap Finish.");
