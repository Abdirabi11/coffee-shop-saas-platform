// Runs one scheduled job once, now, the way the scheduler would: same lock,
// same heartbeat, same event listeners. Local databases only, but the job is
// real: it writes to the database and may send email or call providers.
//
//   npx tsx scripts/run-job.ts <JobName>      (no name: lists them)
//
// Exits 0 only if the job ran and reports no failures of its own.
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://unset");
// A ?host= parameter overrides the host in the URL
const host = (url.searchParams.get("host") ?? url.hostname).replace(/^\[|\]$/g, "");
if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
    console.error(`Refusing to run against non-local database host "${host}"`);
    process.exit(1);
}
console.log(`database: ${host}${url.pathname}`);

const fakeUpstash = await useFakeUpstashIfUnreachable();
process.env.LOG_LEVEL ??= "info";
(globalThis as any).prisma ??= new PrismaClient({ log: [] }); // no query log

const { default: prisma } = await import("../src/config/prisma.ts");
const { scheduledJobs, runScheduledJob } = await import("../src/jobs/scheduler.ts");
const { registerEventHandlers } = await import("../src/events/registerEvents.ts");

async function main(): Promise<boolean> {
    const name = process.argv[2];
    const job = scheduledJobs().find((j) => j.jobName === name);
    if (!job) {
        console.error(name ? `No scheduled job is called "${name}". Jobs:` : "Usage: npx tsx scripts/run-job.ts <JobName>. Jobs:");
        console.error(scheduledJobs().map((j) => `  ${j.jobName}`).join("\n"));
        return false;
    }

    registerEventHandlers();
    let result: unknown;
    const run = await runScheduledJob({ ...job, fn: async () => (result = await job.fn()) });
    if (!run.ran) {
        console.error(`${name} did not run: ${run.reason}`);
        return false;
    }

    // Jobs that work through a list count their failures instead of throwing
    const { failed = 0, errors = 0 } = (result ?? {}) as { failed?: unknown; errors?: unknown };
    const failures = Number(failed) + Number(errors);
    console.log(`${name} ${failures ? "FINISHED WITH FAILURES" : "OK"}: ${JSON.stringify(result ?? null)}`);
    return failures === 0;
}

let ok = false;
try {
    ok = await main();
} catch (error: any) {
    console.error(`${process.argv[2]} FAILED: ${error.message}`);
} finally {
    fakeUpstash?.close();
    await prisma.$disconnect();
}
process.exit(ok ? 0 : 1);
