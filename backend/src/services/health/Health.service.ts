import prisma from "../../config/prisma.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { redis } from "../../lib/redis.ts";

const CHECK_TIMEOUT_MS = 2000;

// Both clients retry or queue on their own for longer than a probe can wait
async function passes(dependency: string, check: () => Promise<unknown>): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`No answer in ${CHECK_TIMEOUT_MS} ms`)), CHECK_TIMEOUT_MS);
    });
    try {
        await Promise.race([check(), timeout]);
        return true;
    } catch (error) {
        logWithContext("warn", "[Health] Dependency check failed", {
            dependency,
            error: error instanceof Error ? error.message : String(error),
        });
        return false;
    } finally {
        clearTimeout(timer);
    }
}

export class HealthService {
    private static inFlight: Promise<boolean> | undefined;

    // The endpoint is public, so requests arriving together share one check
    // instead of each taking a database connection
    static isReady(): Promise<boolean> {
        this.inFlight ??= this.checkDependencies().finally(() => {
            this.inFlight = undefined;
        });
        return this.inFlight;
    }

    private static async checkDependencies(): Promise<boolean> {
        const results = await Promise.all([
            passes("database", () => prisma.$queryRaw`SELECT 1`),
            passes("redis", () => redis.ping()),
        ]);
        return results.every(Boolean);
    }
}
