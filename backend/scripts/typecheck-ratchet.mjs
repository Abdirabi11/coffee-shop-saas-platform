// Type-checks the code reachable from src/server.ts (tsconfig.live.json) and
// fails if it has more errors than typecheck-baseline.json allows.
//
//   npm run typecheck
//
// The baseline may only go down. It is a count, so it can't tell which errors
// are new: when the count goes up, every current error is printed.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { live: baseline } = JSON.parse(readFileSync(new URL("../typecheck-baseline.json", import.meta.url), "utf8"));
if (!Number.isInteger(baseline) || baseline < 0) {
    console.error('typecheck-baseline.json must be { "live": <whole number> }');
    process.exit(1);
}

const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const run = spawnSync(process.execPath, [tsc, "-p", "tsconfig.live.json", "--pretty", "false"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
});
const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
const errors = output.split("\n").filter((line) => line.includes("error TS"));

// tsc crashed, or never checked the code: a low count would mean nothing
if (run.error || run.signal || (run.status !== 0 && errors.length === 0) || errors.some((line) => line.startsWith("error TS"))) {
    console.error("tsc did not complete:", run.error?.message ?? run.signal ?? `exit ${run.status}`);
    console.error(output);
    process.exit(1);
}

console.log(`live: ${errors.length} (baseline ${baseline})`);

if (errors.length > baseline) {
    console.error(`${errors.length - baseline} more type error(s) than the baseline. All current errors:\n`);
    console.error(errors.join("\n"));
    process.exit(1);
}
if (errors.length < baseline) {
    console.log(`Improved: lower "live" in typecheck-baseline.json to ${errors.length}`);
}
