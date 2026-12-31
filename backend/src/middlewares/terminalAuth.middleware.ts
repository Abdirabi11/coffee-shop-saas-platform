import type { Request, Response, NextFunction } from "express";
import { logWithContext } from "../infrastructure/observability/Logger.ts";
import { hitRateLimitWindow } from "../lib/rateLimitWindow.ts";
import { TerminalService } from "../services/pos/Terminal.service.ts";
import { StoreStatusService } from "../services/store/StoreStatus.service.ts";
import { AppError } from "../utils/AppError.ts";

// A registered till, before anyone has unlocked it. Unknown, revoked and
// wrong secret answer the same.
export const terminalAuth = async (req: Request, _res: Response, next: NextFunction) => {
    const uuid = req.get("x-terminal-uuid");
    const secret = req.get("x-terminal-secret");
    const terminal = uuid && secret ? await TerminalService.authenticate(uuid, secret) : null;
    if (!terminal) throw new AppError(401, "TERMINAL_UNAUTHORIZED", "This terminal is not registered");

    if (!(await StoreStatusService.isOperational(terminal.storeUuid))) {
        throw new AppError(409, "STORE_INACTIVE", "This store is not operating");
    }
    req.terminal = terminal;
    next();
};

const UNLOCKS_PER_MINUTE = 30;

// Across everyone on this till; the lockout per person is in the database and
// still holds when Redis doesn't answer
export const unlockRateLimit = async (req: Request, res: Response, next: NextFunction) => {
    let hits;
    try {
        hits = await hitRateLimitWindow(`ratelimit:pos-unlock:${req.terminal!.uuid}`, 60 * 1000);
    } catch (error) {
        logWithContext("error", "[TerminalAuth] Rate limit unavailable", { error: (error as Error).message });
        return next();
    }
    if (hits.count > UNLOCKS_PER_MINUTE) {
        const retryAfter = Math.ceil(hits.ttlMs / 1000);
        res.set("Retry-After", String(retryAfter));
        throw new AppError(429, "RATE_LIMITED", "Too many unlock attempts on this terminal", { retryAfter });
    }
    next();
};
