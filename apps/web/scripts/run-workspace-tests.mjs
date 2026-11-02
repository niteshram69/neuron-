import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const outputDirectory = mkdtempSync(join(tmpdir(), "neuron-web-workspace-"));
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
  });
  if (result.error) throw result.error;
  return result.status === 0;
}

try {
  const compiled = run(compiler, [
    "--project",
    "tsconfig.workspace-tests.json",
    "--outDir",
    outputDirectory,
  ]);

  if (!compiled) {
    process.exitCode = 1;
  } else if (!run(process.execPath, ["--test", join(outputDirectory, "src", "lib", "workspace.test.js")])) {
    process.exitCode = 1;
  }
} finally {
  rmSync(outputDirectory, { recursive: true, force: true });
}
