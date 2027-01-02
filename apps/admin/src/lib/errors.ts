import { ApiError, NetworkError, ReadOnlyError } from "@coffee-shop/api-client";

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
    FORBIDDEN: "You don't have access to this.",
    INSUFFICIENT_ROLE: "Your role doesn't allow this. Ask a manager.",
    INVALID_STATUS_TRANSITION: "Someone else changed this order first. Look at it again.",
    CANNOT_CANCEL_ORDER: "This order can't be cancelled any more. Refund it instead.",
    USE_CANCEL_ENDPOINT: "This order was paid just now, so it wasn't cancelled. A manager can cancel and refund it.",
    REFUND_AMOUNT_EXCEEDS_LIMIT: "That's more than what is left to refund. Close this and open it again to see what is left.",
    NOTHING_TO_REFUND: "Everything paid is already refunded or on its way.",
    PAYMENT_NOT_REFUNDABLE: "This payment can't be refunded.",
    REFUND_SELF_APPROVAL_NOT_ALLOWED: "You requested this refund, so someone else has to approve it.",
    REFUND_NOT_PENDING_APPROVAL: "Someone else already decided on this refund.",
    REFUND_ALREADY_DECIDED: "Someone else already decided on this refund.",
    REFUND_NOT_PAYABLE: "This refund was already paid back or withdrawn. Don't pay it again.",
    TARGET_ROLE_TOO_HIGH: "You can only change people whose role is below yours.",
    ROLE_NOT_ASSIGNABLE: "You can only give roles below your own.",
    CANNOT_MODIFY_SELF: "You can't change this for yourself. Ask someone above you.",
    STORE_ACCESS_NOT_FOUND: "They don't work at this store any more.",
    STAFF_NOT_FOUND: "This person isn't part of this business.",
    PAY_RATE_NOT_ALLOWED: "Only the owner or a business admin can change pay.",
    INVITATION_NOT_FOUND: "This invitation was already accepted or withdrawn.",
    INVITE_FAILED: "The invitation couldn't be emailed. If it is listed as not accepted yet, withdraw it, then try again.",
    TIME_ENTRY_NOT_FOUND: "These hours aren't there any more.",
    TIME_ENTRY_SELF_APPROVE: "These are your own hours, so someone else has to approve them.",
    APPROVAL_SELF: "This is your own request, so someone else has to decide.",
    APPROVAL_NOT_PENDING: "Someone else already decided on this.",
    APPROVAL_NOT_FOUND: "This request isn't there any more.",
    VARIANCE_SELF_APPROVE: "This was your own drawer, so someone else has to sign it off.",
    DRAWER_NOT_RECONCILING: "Someone else already signed off this drawer.",
    DRAWER_ALREADY_COUNTED: "Someone else already counted this drawer.",
    DRAWER_NOT_FOUND: "This drawer isn't there any more.",
    RECONCILIATION_NOT_FOUND: "This day's closing isn't there any more.",
    SHIFT_CONFLICT: "They already have a shift at that time, here or at another store.",
    SHIFT_NOT_FOUND: "This shift isn't there any more.",
    STAFF_NO_STORE_ACCESS: "They don't work at this store any more.",
    DUPLICATE_PRODUCT: "Another product at this store has this SKU.",
    DUPLICATE_CATEGORY: "There's already a category with this name.",
    CATEGORY_NOT_IN_STORE: "That category isn't there any more. Choose another.",
    CATEGORY_NOT_FOUND: "This category isn't there any more.",
    CATEGORY_HAS_PRODUCTS: "There are still products in it, perhaps hidden ones. Move them to another category first.",
    CATEGORY_ORDER_MISMATCH: "Someone else added or deleted a category. Look at the list again, then move it.",
    PRODUCT_NOT_FOUND: "This product isn't there any more.",
    OPTION_GROUP_NOT_FOUND: "This option group isn't there any more.",
    OPTION_NOT_FOUND: "This option isn't there any more.",
    INVALID_SELECTION_RANGE: "The least can't be more than the most.",
    UPLOADS_NOT_CONFIGURED: "Images can't be added yet: this server has no image storage.",
    IMAGE_REFUSED: "The image wasn't accepted. It may be damaged: try another one.",
    IMAGE_STORAGE_FAILED: "The image storage didn't take it. Nothing is wrong with your image: try later, or tell whoever runs this server.",
    TERMINAL_NOT_FOUND: "This till isn't there any more.",
    NO_OPEN_DRAWER: "That drawer was closed. Choose another.",
    INSUFFICIENT_DRAWER_CASH: "There isn't enough cash in that drawer. Choose another.",
    IDEMPOTENCY_IN_PROGRESS: "The first try is still being worked on. Try again in a moment.",
    PLAN_NOT_READY: "To be offered, a plan needs a monthly price and a version.",
    TENANT_NOT_FOUND: "This business isn't there.",
    TENANT_ALREADY_SUSPENDED: "Someone else already suspended this business.",
    TENANT_NOT_SUSPENDED: "Someone else already reactivated this business.",
    USER_ALREADY_BANNED: "Someone else already banned this person.",
    USER_NOT_BANNED: "Someone else already lifted this ban.",
    CANNOT_BAN_SUPER_ADMIN: "This person runs the platform, so they can't be banned.",
    CANNOT_BAN_SELF: "You can't ban yourself.",
    MAINTENANCE_MODE: "We're doing maintenance. Try again in a few minutes.",
};

// What a platform admin wrote for everyone to read, when they wrote anything:
// the one message of the server's that is meant to be shown as it is
const announcement = (message: string) => (["MAINTENANCE_MODE", "Service under maintenance"].includes(message) ? undefined : message);

// `messages` is for a page where a code means something else.
// requestId only with the fallback: a known message says all there is to say
export function describeError(error: unknown, messages: Record<string, string> = {}): { message: string; requestId?: string } {
    if (error instanceof NetworkError) return { message: "Can't reach the server. Check your connection and try again." };
    if (error instanceof ReadOnlyError) return { message: "You're only viewing this business, so nothing was changed." };
    if (error instanceof ApiError) {
        const announced = error.code === "MAINTENANCE_MODE" && announcement(error.message);
        if (announced) return { message: announced };
        const message = messages[error.code] ?? MESSAGES[error.code];
        return message ? { message } : { message: "Something went wrong. Try again.", requestId: error.requestId };
    }
    return { message: "Something went wrong. Try again." };
}
