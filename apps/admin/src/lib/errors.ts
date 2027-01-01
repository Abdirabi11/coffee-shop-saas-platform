import { ApiError, NetworkError } from "@coffee-shop/api-client";

// The one place where an error code becomes words
const MESSAGES: Record<string, string> = {
    VALIDATION_ERROR: "Some of what you entered isn't valid. Check it and try again.",
    INVALID_CREDENTIALS: "That email, phone number or password isn't right.",
    ACCOUNT_BANNED: "This account has been blocked. Contact support.",
    ACCOUNT_BLOCKED: "This account has been blocked. Contact support.",
    ACCOUNT_LOCKED: "Too many wrong attempts, so this account is locked for now. Try again in 30 minutes.",
    USER_NOT_FOUND: "This phone number can't sign in with a code. If your manager added you, use your password.",
    INVALID_OTP: "That code isn't right.",
    OTP_EXPIRED: "That code has expired. Ask for a new one.",
    INVALID_ATTEMPT: "That code can't be used any more. Ask for a new one.",
    TOO_MANY_ATTEMPTS: "Too many wrong codes. Ask for a new one.",
    INVALID_2FA_TOKEN: "That code isn't right.",
    INVALID_TEMP_TOKEN: "That took too long, or there were too many wrong codes. Sign in again.",
    INVALID_CURRENT_PASSWORD: "Your current password isn't right.",
    NO_PASSWORD_SET: "You don't have a password yet. Choose one now.",
    PASSWORD_ALREADY_SET: "You already have a password. Enter it to choose a new one.",
    PASSWORD_TOO_WEAK: "Use at least 8 characters.",
    OTP_NOT_REQUESTED: "Ask for a code first.",
    PHONE_ALREADY_REGISTERED: "There's already an account with this phone number. Sign in instead.",
    EMAIL_ALREADY_IN_USE: "There's already an account with this email. Sign in instead.",
    INVALID_OR_EXPIRED_TOKEN: "This link was already used or is too old. Ask for a new one.",
    INVALID_OR_EXPIRED_INVITATION: "This invitation was already used, withdrawn, or is too old. Ask for a new one.",
    EMAIL_MISMATCH: "This invitation was sent to a different email address. Sign in with that account.",
    ACCOUNT_EXISTS: "You already have an account with this email. Sign in to accept the invitation.",
    USER_ALREADY_MEMBER: "You already belong to this business.",
    PLAN_LIMIT_REACHED: "This business's plan has no room for more. Its owner can contact support to change it.",
    NO_ACTIVE_SUBSCRIPTION: "This business has no active plan. Ask its owner.",
    RATE_LIMITED: "Too many attempts.",
    RATE_LIMIT_EXCEEDED: "Too many attempts.",
    MAINTENANCE_MODE: "We're doing maintenance. Try again in a few minutes.",
};

// requestId only with the fallback: a known message says all there is to say
export function describeError(error: unknown): { message: string; requestId?: string } {
    if (error instanceof NetworkError) return { message: "Can't reach the server. Check your connection and try again." };
    if (error instanceof ApiError) {
        const message = MESSAGES[error.code];
        return message ? { message } : { message: "Something went wrong. Try again.", requestId: error.requestId };
    }
    return { message: "Something went wrong. Try again." };
}
