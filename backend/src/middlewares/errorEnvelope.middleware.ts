import type { Request, Response, NextFunction } from "express";
import { env } from "../config/env.ts";

// Gives every JSON error response one shape, whatever the call site wrote:
//   { success: false, error: { code, message, details? }, requestId }
// Mounted before every other middleware. New code throws AppError instead of
// relying on the conversion; success bodies are never touched.

const CODE = /^[A-Z][A-Z0-9_]*$/;
// "ORDER_NOT_PAYABLE: CANCELLED", thrown by services as a code plus a detail
const CODE_WITH_DETAIL = /^([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+):\s+(.+)$/s;

const CODE_BY_STATUS: Record<number, string> = {
    400: "BAD_REQUEST",
    401: "UNAUTHENTICATED",
    402: "PAYMENT_REQUIRED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    409: "CONFLICT",
    413: "PAYLOAD_TOO_LARGE",
    422: "UNPROCESSABLE",
    429: "RATE_LIMITED",
};
const codeFor = (status: number) => CODE_BY_STATUS[status] ?? (status >= 500 ? "INTERNAL_ERROR" : "BAD_REQUEST");

export const GENERIC_SERVER_MESSAGE = "An unexpected error occurred. Please try again later.";

type Dict = Record<string, unknown>;
const isDict = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

function humanize(code: string): string {
    const words = code.toLowerCase().replace(/_+/g, " ").trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

type FieldError = { field: string; message: string };

// Zod's .format(): { _errors: [], name: { _errors: ["Required"] } }
function flattenZodFormat(node: Dict, path: string[] = []): FieldError[] {
    const own = (Array.isArray(node._errors) ? node._errors : []).map((message) => ({
        field: path.join("."),
        message: String(message),
    }));
    const nested = Object.entries(node).flatMap(([key, child]) =>
        key !== "_errors" && isDict(child) ? flattenZodFormat(child, [...path, key]) : []
    );
    return [...own, ...nested];
}

// Validation problems become [{ field, message }]; anything else is kept
function normalizeDetails(details: unknown): unknown {
    if (isDict(details) && Array.isArray(details._errors)) return flattenZodFormat(details);
    // Raw Zod or Joi issues
    if (Array.isArray(details) && details.length > 0 && details.every((d) => isDict(d) && Array.isArray(d.path) && text(d.message))) {
        return details.map((d) => ({ field: d.path.join("."), message: d.message }));
    }
    return details;
}

function collectDetails(body: Dict, extras: Dict): unknown {
    const rest = { ...extras };
    // `errors` on its own is the validation list; next to `details` it's an extra
    const key = "details" in body ? "details" : "errors" in body ? "errors" : undefined;
    if (!key) return Object.keys(rest).length > 0 ? rest : undefined;

    delete rest[key];
    const main = normalizeDetails(body[key]);
    if (Object.keys(rest).length === 0) return main ?? undefined;
    return isDict(main) ? { ...rest, ...main } : { ...rest, [key]: main };
}

export function toErrorEnvelope(
    status: number,
    body: unknown,
    { requestId, isProduction }: { requestId?: string; isProduction: boolean }
) {
    const hideServerError = status >= 500 && isProduction;

    if (isDict(body) && isDict(body.error) && text(body.error.code) && text(body.error.message)) {
        return {
            ...body,
            success: false,
            error: hideServerError ? { code: body.error.code, message: GENERIC_SERVER_MESSAGE } : body.error,
            requestId: body.requestId ?? requestId,
        };
    }

    let code = codeFor(status);
    let message: string | undefined;
    let details: unknown;

    if (isDict(body)) {
        const { success: _success, requestId: _requestId, error, message: bodyMessage, ...extras } = body;
        const errorText = text(error);
        const withDetail = errorText?.match(CODE_WITH_DETAIL);

        if (errorText && CODE.test(errorText)) {
            code = errorText;
            message = text(bodyMessage) ?? humanize(code);
        } else if (withDetail) {
            code = withDetail[1];
            message = text(bodyMessage) ?? `${humanize(code)}: ${withDetail[2]}`;
        } else if (errorText) {
            message = errorText;
            if (bodyMessage !== undefined && bodyMessage !== errorText) extras.message = bodyMessage;
        } else {
            message = text(bodyMessage);
            if (error !== undefined && error !== null) extras.error = error;
        }
        details = collectDetails(body, extras);
    } else if (Array.isArray(body)) {
        details = body;
    } else {
        message = text(body);
    }

    return {
        success: false,
        error: {
            code,
            message: hideServerError ? GENERIC_SERVER_MESSAGE : message ?? humanize(code),
            // Can hold a raw error message
            ...(details !== undefined && !hideServerError && { details }),
        },
        requestId,
    };
}

export function errorEnvelope(req: Request, res: Response, next: NextFunction) {
    const sendJson = res.json.bind(res);
    res.json = (body?: unknown) =>
        sendJson(
            res.statusCode >= 400
                ? toErrorEnvelope(res.statusCode, body, {
                      requestId: req.requestId,
                      isProduction: env.NODE_ENV === "production",
                  })
                : body
        );
    next();
}
