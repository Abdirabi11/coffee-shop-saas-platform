import type { Request, Response, NextFunction } from "express";
import { hitRateLimitWindow } from "../lib/rateLimitWindow.ts";
import { logWithContext } from "../infrastructure/observability/Logger.ts";
import { MetricsService } from "../infrastructure/observability/MetricsService.ts";
import { clientIp } from "../utils/clientIp.ts";

  
interface RateLimitConfig {
    windowMs: number;    // Time window in milliseconds
    maxAttempts: number;  // Max attempts within window
    keyPrefix: string;    // Redis key prefix
    keyExtractor: (req: Request) => string; // How to identify the requester
    message?: string;
}
 
function createRateLimiter(config: RateLimitConfig) {
    return async (req: Request, res: Response, next: NextFunction) => {
        const key = `ratelimit:${config.keyPrefix}:${config.keyExtractor(req)}`;
    
        try {
            const { count: current, ttlMs: ttl } = await hitRateLimitWindow(key, config.windowMs);
        
            // Set rate limit headers
            res.setHeader("X-RateLimit-Limit", config.maxAttempts);
            res.setHeader("X-RateLimit-Remaining", Math.max(0, config.maxAttempts - current));
        
            if (current > config.maxAttempts) {
                res.setHeader("Retry-After", Math.ceil(ttl / 1000));
        
                logWithContext("warn", "[RateLimit] Blocked", {
                    prefix: config.keyPrefix,
                    key: config.keyExtractor(req),
                    attempts: current,
                    limit: config.maxAttempts,
                });
        
                MetricsService.increment("security.rate_limit_hit", 1, {
                    endpoint: config.keyPrefix,
                });
        
                return res.status(429).json({
                    success: false,
                    error: "RATE_LIMITED",
                    message: config.message || "Too many attempts. Please try again later.",
                    retryAfter: Math.ceil(ttl / 1000),
                });
            }
        
            next();
        } catch (error: any) {
            // If Redis fails, let the request through (fail open for auth)
            // but log it for monitoring
            logWithContext("error", "[RateLimit] Redis error — failing open", {
                error: error.message,
            });
            next();
        }
    };
}
 
// ── Extractors ──────────────────────────────────────────────────────────
 
// The client address as Express resolves it from "trust proxy"; the raw
// X-Forwarded-For is whatever the client sent, so it can't pick the bucket
function getIP(req: Request): string {
    return clientIp(req);
}
 
// The signed-in user, else the address. Never a body field: the caller could
// change it on every request and never reach the limit.
function getUserFromToken(req: Request): string {
    return req.user?.userUuid || getIP(req);
}
 
// ── Pre-configured limiters
 
// Login/OTP: 5 attempts per IP per 15 minutes
export const loginRateLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxAttempts: 5,
    keyPrefix: "login",
    keyExtractor: getIP,
    message: "Too many login attempts. Please try again in 15 minutes.",
});
 
// OTP and 2FA codes: 5 attempts per IP per 15 minutes. Guesses are also counted
// per login attempt and per 2FA temp token, whatever the address.
export const otpRateLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxAttempts: 5,
    keyPrefix: "otp",
    keyExtractor: getIP,
    message: "Too many OTP attempts. Please try again in 15 minutes.",
});
 
// Token rotation: 20 per user per 15 minutes (higher — mobile apps rotate frequently)
export const tokenRotateRateLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxAttempts: 20,
    keyPrefix: "rotate",
    keyExtractor: getUserFromToken,
    message: "Too many token rotation attempts.",
});
 
// Password reset: 3 per IP per hour
export const passwordResetRateLimit = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    maxAttempts: 3,
    keyPrefix: "pwreset",
    keyExtractor: getIP,
    message: "Too many password reset attempts. Please try again in 1 hour.",
});
 
// Password change: 5 per user per hour
export const passwordChangeRateLimit = createRateLimiter({
        windowMs: 60 * 60 * 1000,
        maxAttempts: 5,
        keyPrefix: "pwchange",
        keyExtractor: getUserFromToken,
        message: "Too many password change attempts.",
});
 
// Accepting a staff invitation: 10 per IP per 15 minutes. Its own counter,
// so accepting doesn't use up login attempts (or the other way round).
export const invitationAcceptRateLimit = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxAttempts: 10,
    keyPrefix: "invite-accept",
    keyExtractor: getIP,
    message: "Too many invitation attempts. Please try again in 15 minutes.",
});

// Generic API rate limit: 100 per IP per minute (for general protection)
export const apiRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxAttempts: 100,
    keyPrefix: "api",
    keyExtractor: getIP,
    message: "Too many requests. Please slow down.",
});
 