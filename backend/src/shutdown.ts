import type { Server } from "node:http";
import prisma from "./config/prisma.ts";
import { logWithContext } from "./infrastructure/observability/Logger.ts";
import { runningJobs, whenJobsFinish } from "./jobs/jobLock.ts";
import { stopScheduler } from "./jobs/scheduler.ts";
import type { DashboardSocket } from "./websockets/DashboardSocket.ts";

// Hosts usually kill the process 30 s after SIGTERM: these add up to less
const DRAIN_TIMEOUT_MS = 25_000;
const DISCONNECT_TIMEOUT_MS = 3_000;

// Resolves false if `work` isn't done in time
function within(ms: number, work: Promise<unknown>): Promise<boolean> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(false), ms);
        work.then(() => resolve(true), reject).finally(() => clearTimeout(timer));
    });
}

// On SIGTERM or SIGINT: take no new requests, sockets or jobs, let the ones
// in progress finish, then exit. A second signal exits at once.
export function installShutdownHandlers(httpServer: Server, dashboardSocket: DashboardSocket) {
    let stopping = false;

    const shutdown = async (signal: NodeJS.Signals) => {
        if (stopping) {
            logWithContext("warn", "[Shutdown] Second signal, exiting now", { signal, runningJobs: runningJobs() });
            process.exit(1);
        }
        stopping = true;
        logWithContext("info", "[Shutdown] Stopping", { signal, runningJobs: runningJobs() });

        try {
            stopScheduler();
            const requestsDone = new Promise<void>((resolve) => httpServer.close(() => resolve()));
            const drained = await within(
                DRAIN_TIMEOUT_MS,
                Promise.all([requestsDone, dashboardSocket.close(), whenJobsFinish()])
            );
            if (!drained) {
                // An unfinished job's lease expires by itself (jobLock.ts)
                logWithContext("warn", "[Shutdown] Gave up waiting", { runningJobs: runningJobs() });
            }
            await within(DISCONNECT_TIMEOUT_MS, prisma.$disconnect());
            logWithContext("info", "[Shutdown] Done");
            process.exit(0);
        } catch (error) {
            logWithContext("error", "[Shutdown] Failed", { error: error instanceof Error ? error.message : String(error) });
            process.exit(1);
        }
    };

    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
}
