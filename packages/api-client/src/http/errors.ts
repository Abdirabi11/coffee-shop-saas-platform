// What a call can fail with. Branch on `code`, never on `message`.

// The server (or something in front of it) answered with an error
export class ApiError extends Error {
    override name = "ApiError";
    readonly status: number;
    readonly code: string; // ErrorCode in shared-types has the known ones
    readonly details: unknown; // VALIDATION_ERROR: [{ field, message }]
    readonly requestId: string | undefined;
    readonly retryAfter: number | undefined; // seconds

    constructor(error: { status: number; code: string; message: string; details?: unknown; requestId?: string; retryAfter?: number }) {
        super(error.message);
        this.status = error.status;
        this.code = error.code;
        this.details = error.details;
        this.requestId = error.requestId;
        this.retryAfter = error.retryAfter;
    }
}

// No answer. "unknown": the server may or may not have acted on it, so repeat
// a mutation only with the same idempotency key. "not_sent": it never got it.
export class NetworkError extends Error {
    override name = "NetworkError";
    readonly outcome: "not_sent" | "unknown";

    constructor(outcome: "not_sent" | "unknown", message: string, cause?: unknown) {
        super(message, { cause });
        this.outcome = outcome;
    }
}

// The answer isn't what the endpoint's schema says. The request did succeed.
export class ApiSchemaError extends Error {
    override name = "ApiSchemaError";
    readonly endpoint: string;
    readonly issues: ReadonlyArray<{ path: string; message: string }>; // no values: they can be personal data

    constructor(endpoint: string, issues: ReadonlyArray<{ path: string; message: string }>) {
        super(`Unexpected response from ${endpoint}: ${issues.map((i) => `${i.path || "(root)"} ${i.message}`).join("; ")}`);
        this.endpoint = endpoint;
        this.issues = issues;
    }
}

export class TenantRequiredError extends Error {
    override name = "TenantRequiredError";
    constructor(endpoint: string) {
        super(`${endpoint} needs a tenant, and none is selected`);
    }
}

// Refused here, without asking the server: see isReadOnly in ApiClientConfig
export class ReadOnlyError extends Error {
    override name = "ReadOnlyError";
    constructor(endpoint: string) {
        super(`${endpoint} would change something while only viewing`);
    }
}

// Not JSON: a proxy's error page, a hotel Wi-Fi login page
export const UPSTREAM_ERROR = "UPSTREAM_ERROR";

export const signedOutError = () => new ApiError({ status: 401, code: "AUTH_REQUIRED", message: "Not signed in" });

type Dict = Record<string, unknown>;
const isDict = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

const CODE = /^[A-Z][A-Z0-9_]*$/;
const CODE_WITH_DETAIL = /^([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+):\s+(.+)$/s;
const CODE_BY_STATUS: Record<number, string> = {
    400: "BAD_REQUEST", 401: "UNAUTHENTICATED", 402: "PAYMENT_REQUIRED", 403: "FORBIDDEN", 404: "NOT_FOUND",
    409: "CONFLICT", 413: "PAYLOAD_TOO_LARGE", 422: "UNPROCESSABLE", 429: "RATE_LIMITED",
};

const STANDARD_KEYS = new Set(["success", "requestId", "error", "message", "details", "errors"]);

function secondsFrom(details: unknown, header: string | null): number | undefined {
    if (isDict(details) && typeof details.retryAfter === "number") return details.retryAfter;
    if (!header) return undefined;
    const seconds = /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - Date.now()) / 1000);
    return Number.isNaN(seconds) ? undefined : Math.max(0, seconds);
}

// The server's envelope, and the shapes it converts into one
// (errorEnvelope.middleware.ts), in case an answer got past that
export function toApiError(status: number, body: unknown, header: (name: string) => string | null): ApiError {
    const requestId = (isDict(body) && text(body.requestId)) || (header("x-request-id") ?? undefined);
    if (!isDict(body)) {
        return new ApiError({
            status, code: UPSTREAM_ERROR, message: `Unexpected answer (HTTP ${status})`, requestId, retryAfter: secondsFrom(undefined, header("retry-after")),
        });
    }

    let code = CODE_BY_STATUS[status] ?? (status >= 500 ? "INTERNAL_ERROR" : "BAD_REQUEST");
    let message = text(body.message);
    let details: unknown;
    if (isDict(body.error)) {
        code = text(body.error.code) ?? code;
        message = text(body.error.message) ?? message;
        details = body.error.details;
    } else {
        const extras = Object.fromEntries(Object.entries(body).filter(([key]) => !STANDARD_KEYS.has(key)));
        const errorText = text(body.error);
        const withDetail = errorText?.match(CODE_WITH_DETAIL);
        if (errorText && CODE.test(errorText)) code = errorText;
        else if (withDetail?.[1]) [code, message] = [withDetail[1], message ?? withDetail[2]];
        else message = errorText ?? message;
        const list = body.details ?? body.errors;
        if (Object.keys(extras).length === 0) details = list;
        else details = isDict(list) ? { ...extras, ...list } : { ...extras, ...(list !== undefined && { errors: list }) };
    }
    return new ApiError({
        status, code, message: message ?? code, details, requestId, retryAfter: secondsFrom(details, header("retry-after")),
    });
}
