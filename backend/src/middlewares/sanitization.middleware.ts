import type { Request, Response, NextFunction } from "express";

// Keys that could reach a prototype or pass for an operator
const DROPPED_KEYS = new Set(["constructor", "prototype"]);

// Secrets are compared or hashed exactly as sent, spaces included
const UNTRIMMED_FIELDS = new Set([
    "password",
    "newPassword",
    "currentPassword",
    "pin",
    "newPin",
    "managerPin",
    "token",
    "code",
    "refreshToken",
    "idToken",
    "identityToken",
    "biometricToken",
]);

// Trims body strings and drops dangerous keys. It does not escape HTML: text
// is stored as typed and escaped where it is output (React, escapeHtml in
// Email.service.ts). Validation is the routes' job.
export const sanitizeInput = (req: Request, _res: Response, next: NextFunction) => {
    req.body = sanitizeValue(req.body);
    next();
};

function sanitizeValue(value: unknown, field?: string): unknown {
    if (typeof value === "string") {
        return field !== undefined && UNTRIMMED_FIELDS.has(field) ? value : value.trim();
    }
    if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, field));

    // Webhook routes carry the raw bytes their signature is checked against
    if (value === null || typeof value !== "object" || Buffer.isBuffer(value)) return value;

    const sanitized: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (key.startsWith("__") || key.startsWith("$") || DROPPED_KEYS.has(key)) continue;
        sanitized[key] = sanitizeValue(entry, key);
    }
    return sanitized;
}
