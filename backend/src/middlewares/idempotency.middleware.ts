import type { Request, Response, NextFunction } from "express";
import prisma from "../config/prisma.ts"
import { logWithContext } from "../infrastructure/observability/Logger.ts";
import { IdempotencyService } from "../services/order/Idempotency.service.ts";
import { AppError } from "../utils/AppError.ts";

const KEEP_MS = 24 * 60 * 60 * 1000;
// How long a request may hold its key. After that it's taken to have died
// with the process, and the key can be used again.
const IN_PROGRESS_MS = 5 * 60 * 1000;
// Placeholder statusCode until the response is known, as in IdempotencyService
const IN_PROGRESS = 0;

// Runs a request once per Idempotency-Key. The key is claimed (unique insert)
// before the handler runs, so a concurrent duplicate gets a 409, not a second
// execution; a later one gets the stored response.
export const idempotencyMiddleware = async (req: Request, res: Response, next: NextFunction) => {
    const key = req.get("idempotency-key");
    if (!key) {
        throw new AppError(400, "IDEMPOTENCY_KEY_REQUIRED", "Idempotency-Key header required for this operation");
    }
    const tenantUuid = req.tenant?.uuid;
    if (!tenantUuid) {
        throw new AppError(400, "TENANT_REQUIRED", "Tenant context required for idempotency");
    }

    const route = req.method + " " + req.originalUrl;
    const requestHash = IdempotencyService.hashRequest(req.body ?? {});

    await prisma.idempotencyKey.deleteMany({
        where: { tenantUuid, key, route, expiresAt: { lt: new Date() } },
    });

    let claimUuid: string;
    try {
        const claim = await prisma.idempotencyKey.create({
            data: {
                tenantUuid,
                key,
                route,
                requestHash,
                response: {},
                statusCode: IN_PROGRESS,
                expiresAt: new Date(Date.now() + IN_PROGRESS_MS),
            },
            select: { uuid: true },
        });
        claimUuid = claim.uuid;
    } catch (error) {
        if (!IdempotencyService.isClaimConflict(error)) throw error;

        const existing = await prisma.idempotencyKey.findUnique({
            where: { tenantUuid_key_route: { tenantUuid, key, route } },
        });
        // Rows from before hashing have no hash to compare
        if (existing?.requestHash && existing.requestHash !== requestHash) {
            throw new AppError(409, "IDEMPOTENCY_KEY_MISMATCH", "This Idempotency-Key was used with a different request");
        }
        // Gone: the other request failed and released it just now
        if (!existing || existing.statusCode === IN_PROGRESS) {
            throw new AppError(409, "IDEMPOTENCY_IN_PROGRESS", "A request with this Idempotency-Key is still being processed");
        }
        logWithContext("info", "[Idempotency] Returning stored response", { route });
        return res.status(existing.statusCode).json(existing.response);
    }

    // Only a claim that is still ours: it may have expired and been taken over
    const settle = async (statusCode: number, body: unknown) => {
        const ours = { uuid: claimUuid, statusCode: IN_PROGRESS };
        try {
            // A failure or a rate limit says nothing lasting about the
            // request: release the key so it can be retried
            if (statusCode >= 500 || statusCode === 429) {
                await prisma.idempotencyKey.deleteMany({ where: ours });
                return;
            }
            await prisma.idempotencyKey.updateMany({
                where: ours,
                data: {
                    // Round-trip through JSON so Dates are stored as ISO strings
                    response: JSON.parse(JSON.stringify(body ?? {})),
                    statusCode,
                    expiresAt: new Date(Date.now() + KEEP_MS),
                },
            });
        } catch (error: unknown) {
            logWithContext("error", "[Idempotency] Failed to store response", {
                route,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    };

    let settled = false;
    const sendJson = res.json.bind(res);
    res.json = (body?: unknown) => {
        if (settled) return sendJson(body);
        settled = true;
        // Stored before it is sent, so an immediate retry finds it
        settle(res.statusCode, body).then(() => sendJson(body)).catch(next);
        return res;
    };
    // Answered without res.json: there is no response to replay
    res.once("finish", () => {
        if (!settled) void settle(500, undefined);
    });

    next();
};
