import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { hitRateLimitWindow } from "../lib/rateLimitWindow.ts";
import { logWithContext } from "../infrastructure/observability/Logger.ts";
import { MetricsService } from "../infrastructure/observability/MetricsService.ts";
import { clientIp } from "../utils/clientIp.ts";
import { verifyRefreshToken } from "../utils/jwt.ts";

  
interface RateLimitConfig {
    windowMs: number;    // Time window in milliseconds
    maxAttempts: number;  // Max attempts within window
    keyPrefix: string;    // Redis key prefix
    keyExtractor: (req: Request) => string | null; // How to identify the requester; null: not counted
    message?: string;
}
 
function createRateLimiter(config: RateLimitConfig) {
    return async (req: Request, res: Response, next: NextFunction) => {
        const requester = config.keyExtractor(req);
        if (requester === null) return next();
        const key = `ratelimit:${config.keyPrefix}:${requester}`;
    
        try {
            const { count: current, ttlMs: ttl } = await hitRateLimitWindow(key, config.windowMs);
        
            // Set rate limit headers
            res.setHeader("X-RateLimit-Limit", config.maxAttempts);
            res.setHeader("X-RateLimit-Remaining", Math.max(0, config.maxAttempts - current));
        
            if (current > config.maxAttempts) {
                res.setHeader("Retry-After", Math.ceil(ttl / 1000));
        
                logWithContext("warn", "[RateLimit] Blocked", {
                    prefix: config.keyPrefix,
                    key: requester,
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
 
// Whom a login or password request is about. Hashed: the key also goes to the
// log. A body that names nobody valid is left to the validator to refuse.
function identityKey(value: unknown): string | null {
    if (typeof value !== "string" || !value.trim()) return null;
    return crypto.createHash("sha256").update(value.trim().toLowerCase()).digest("hex").slice(0, 32);
}

// "+252..." and "252..." are the same phone
const phoneKey = (phone: unknown) => identityKey(typeof phone === "string" ? phone.trim().replace(/^\+/, "") : null);

// The same one AuthService.loginWithPassword looks up: the email, else the phone
const loginKey = (req: Request) => (req.body?.email ? identityKey(req.body.email) : phoneKey(req.body?.phoneNumber));

// The owner of the refresh token, only if its signature holds
function refreshTokenUser(req: Request): string | null {
    const token: unknown = req.body?.refreshToken || req.cookies?.refreshToken;
    if (typeof token !== "string") return null;
    try {
        return verifyRefreshToken(token).userUuid || null;
    } catch {
        return null;
    }
}
 
// ── Pre-configured limiters
//
// Two counters where someone's identity is known. The tight one follows the
// account, so changing address doesn't help a guesser. The wide one follows
// the address, which everyone on a shop's Wi-Fi shares.

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

// Sign-ins and code requests: 60 per IP per 15 minutes, counted together
const loginIpRateLimit = createRateLimiter({
    windowMs: FIFTEEN_MINUTES,
    maxAttempts: 60,
    keyPrefix: "login-ip",
    keyExtractor: getIP,
    message: "Too many login attempts. Please try again in 15 minutes.",
});

// Password login: 5 per account per 15 minutes
export const loginRateLimit = [loginIpRateLimit, createRateLimiter({
    windowMs: FIFTEEN_MINUTES,
    maxAttempts: 5,
    keyPrefix: "login",
    keyExtractor: loginKey,
    message: "Too many login attempts. Please try again in 15 minutes.",
})];

// Asking for a code by SMS, to sign up or in: 5 per phone per 15 minutes
export const otpRequestRateLimit = [loginIpRateLimit, createRateLimiter({
    windowMs: FIFTEEN_MINUTES,
    maxAttempts: 5,
    keyPrefix: "otp-request",
    keyExtractor: (req) => phoneKey(req.body?.phoneNumber),
    message: "Too many codes requested. Please try again in 15 minutes.",
})];
 
// OTP and 2FA codes: 60 per IP per 15 minutes. Guesses are also counted per
// login attempt, per signup and per 2FA temp token, whatever the address.
export const otpRateLimit = createRateLimiter({
    windowMs: FIFTEEN_MINUTES,
    maxAttempts: 60,
    keyPrefix: "otp",
    keyExtractor: getIP,
    message: "Too many OTP attempts. Please try again in 15 minutes.",
});

// Google, Apple and biometric login: 30 per IP per 15 minutes, together. Who
// it is isn't known until the provider's token is checked.
export const externalLoginRateLimit = createRateLimiter({
    windowMs: FIFTEEN_MINUTES,
    maxAttempts: 30,
    keyPrefix: "login-external",
    keyExtractor: getIP,
    message: "Too many login attempts. Please try again in 15 minutes.",
});
 
// Token rotation: 600 per IP and 60 per user per 15 minutes
export const tokenRotateRateLimit = [createRateLimiter({
    windowMs: FIFTEEN_MINUTES,
    maxAttempts: 600,
    keyPrefix: "rotate-ip",
    keyExtractor: getIP,
    message: "Too many token rotation attempts.",
}), createRateLimiter({
    windowMs: FIFTEEN_MINUTES,
    maxAttempts: 60,
    keyPrefix: "rotate",
    keyExtractor: refreshTokenUser,
    message: "Too many token rotation attempts.",
})];
 
// Password reset, asking for the link and using it: 30 per IP per hour
export const passwordResetRateLimit = createRateLimiter({
    windowMs: HOUR,
    maxAttempts: 30,
    keyPrefix: "pwreset-ip",
    keyExtractor: getIP,
    message: "Too many password reset attempts. Please try again in 1 hour.",
});

// ...and asking for the link: 3 per email per hour
export const passwordForgotRateLimit = [passwordResetRateLimit, createRateLimiter({
    windowMs: HOUR,
    maxAttempts: 3,
    keyPrefix: "pwreset",
    keyExtractor: (req) => identityKey(req.body?.email),
    message: "Too many password reset attempts. Please try again in 1 hour.",
})];

// Setting a first password: 60 per IP and 5 per user per hour
export const passwordSetRateLimit = [createRateLimiter({
    windowMs: HOUR,
    maxAttempts: 60,
    keyPrefix: "pwset-ip",
    keyExtractor: getIP,
    message: "Too many password attempts. Please try again in 1 hour.",
}), createRateLimiter({
    windowMs: HOUR,
    maxAttempts: 5,
    keyPrefix: "pwset",
    keyExtractor: getUserFromToken,
    message: "Too many password attempts. Please try again in 1 hour.",
})];
 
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
 