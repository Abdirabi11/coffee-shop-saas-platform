import type { Request, Response, NextFunction } from "express";
import { env } from "../config/env.ts";
import { logger } from "../infrastructure/observability/Logger.ts";
import { AppError } from "../utils/AppError.ts";
import { GENERIC_SERVER_MESSAGE } from "./errorEnvelope.middleware.ts";

interface HttpError extends Error {
  statusCode?: number;
  status?: number;
  code?: string;
  type?: string; // set by body-parser
}

// Body-parser errors, with our wording: theirs quotes the request body
function asAppError(err: HttpError): AppError | undefined {
  if (err instanceof AppError) return err;
  if (err.type === "entity.parse.failed") return new AppError(400, "INVALID_JSON", "The request body is not valid JSON");
  if (err.type === "entity.too.large") return new AppError(413, "PAYLOAD_TOO_LARGE", "The request body is too large");
  return undefined;
}

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({
    success: false,
    error: {
      code: "NOT_FOUND",
      message: `Route ${req.method} ${req.originalUrl} not found`,
    },
    requestId: req.requestId,
  });
}

// Express only treats a middleware as an error handler when it declares
// exactly 4 parameters — `next` must stay even though it's unused.
export function errorHandler(
  err: HttpError,
  req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  next: NextFunction
) {
  const appError = asAppError(err);
  if (appError && appError.status < 500) {
    logger.warn({
      msg: "Request rejected",
      requestId: req.requestId,
      method: req.method,
      path: req.originalUrl,
      statusCode: appError.status,
      errorCode: appError.code,
    });
    res.status(appError.status).json({
      success: false,
      error: {
        code: appError.code,
        message: appError.message,
        ...(appError.details !== undefined && { details: appError.details }),
      },
      requestId: req.requestId,
    });
    return;
  }

  const statusCode = err.statusCode ?? err.status ?? 500;
  const isServerError = statusCode >= 500;
  const isProduction = env.NODE_ENV === "production";

  logger.error({
    msg: "Unhandled request error",
    requestId: req.requestId,
    method: req.method,
    path: req.originalUrl,
    statusCode,
    errorName: err.name,
    errorCode: err.code,
    errorMessage: err.message,
    stack: err.stack,
  });

  const message =
    isServerError && isProduction
      ? GENERIC_SERVER_MESSAGE
      : err.message || "An error occurred";

  res.status(statusCode).json({
    success: false,
    error: {
      code: err.code ?? (isServerError ? "INTERNAL_ERROR" : "REQUEST_ERROR"),
      message,
      ...(isProduction ? {} : { stack: err.stack?.split("\n") }),
    },
    requestId: req.requestId,
  });
}
