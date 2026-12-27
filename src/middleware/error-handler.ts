import type { NextFunction, Request, Response } from "express";

import { AppError } from "../lib/app-error.js";
import type { ApiFailure } from "../lib/api-response.js";

type BodyParserError = Error & {
  type?: string;
  status?: number;
  statusCode?: number;
};

/**
 * Converts any thrown value into an AppError. Unknown errors never leak their
 * message to clients; they are logged server-side and replaced with a generic
 * message. Payload parsing failures from express.json() are mapped to 4xx.
 */
function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }

  const candidate = error as BodyParserError | null;
  const type = candidate?.type;

  if (type === "entity.parse.failed") {
    return new AppError(400, "INVALID_JSON", "Request body contains invalid JSON.");
  }

  if (type === "entity.too.large") {
    return new AppError(413, "PAYLOAD_TOO_LARGE", "Request body is too large.");
  }

  const status = candidate?.status ?? candidate?.statusCode;
  if (typeof status === "number" && status >= 400 && status < 500) {
    return new AppError(status, "BAD_REQUEST", "The request could not be processed.");
  }

  return new AppError(500, "INTERNAL_SERVER_ERROR", "Something went wrong on our side. Please try again.");
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, "ROUTE_NOT_FOUND", `Route ${req.method} ${req.originalUrl} was not found.`));
}

// Express identifies error middleware by its four-argument signature, so the
// unused `next` parameter must stay in place.
export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction): void {
  const appError = normalizeError(error);

  if (appError.statusCode >= 500) {
    // Structured logger with redaction arrives with the Phase 3 backend foundation.
    console.error(`[error] ${req.method} ${req.originalUrl}`, error);
  }

  const body: ApiFailure = {
    success: false,
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details !== undefined ? { details: appError.details } : {}),
    },
  };

  res.status(appError.statusCode).json(body);
}
