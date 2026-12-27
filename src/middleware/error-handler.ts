import type { ErrorRequestHandler, NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import type { Logger } from "pino";
import { z } from "zod";

import { logger as defaultLogger } from "../config/logger.js";
import { AppError } from "../lib/app-error.js";
import type { ApiFailure } from "../lib/api-response.js";

type BodyParserError = Error & {
  type?: string;
  status?: number;
  statusCode?: number;
};

function isDuplicateKeyError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { code?: unknown }).code === 11000;
}

function isMulterError(error: unknown): error is Error & { name: "MulterError"; code?: string } {
  return (
    error instanceof Error &&
    error.name === "MulterError" &&
    typeof (error as { code?: unknown }).code === "string"
  );
}

function validationIssues(error: z.ZodError): { path: string; message: string; code: string }[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
    code: issue.code,
  }));
}

/**
 * Converts any thrown value into an AppError. Unknown errors never leak their
 * message to clients; they are logged server-side and replaced with a generic
 * message.
 */
export function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }

  if (error instanceof z.ZodError) {
    return new AppError(422, "VALIDATION_ERROR", "The request contains invalid data.", {
      issues: validationIssues(error),
    });
  }

  const candidate = error as BodyParserError | null;
  const type = candidate?.type;

  if (type === "entity.parse.failed") {
    return new AppError(400, "INVALID_JSON", "Request body contains invalid JSON.");
  }

  if (type === "entity.too.large") {
    return new AppError(413, "PAYLOAD_TOO_LARGE", "Request body is too large.");
  }

  if (isMulterError(error)) {
    if (error.code === "LIMIT_FILE_SIZE") {
      return new AppError(413, "IMAGE_TOO_LARGE", "Images must be 5 MB or smaller.");
    }
    return new AppError(
      400,
      "INVALID_UPLOAD",
      'The upload could not be processed. Send a single image in the "image" field.',
    );
  }

  if (error instanceof mongoose.Error.ValidationError) {
    const issues = Object.values(error.errors).map((fieldError) => ({
      path: fieldError.path,
      message: fieldError.message,
      code: fieldError.kind ?? "invalid",
    }));
    return new AppError(422, "VALIDATION_ERROR", "The request contains invalid data.", { issues });
  }

  if (error instanceof mongoose.Error.CastError) {
    return new AppError(400, "INVALID_IDENTIFIER", "The provided identifier is not valid.");
  }

  if (isDuplicateKeyError(error)) {
    return new AppError(409, "CONFLICT", "A record with the same unique value already exists.");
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

/**
 * Creates the central error handler. Operational errors (AppError) are sent to
 * clients with their stable code; 5xx errors are logged through the redacted
 * Pino logger without exposing internals in the response.
 */
export function createErrorHandler(log: Logger = defaultLogger): ErrorRequestHandler {
  // Express identifies error middleware by its four-argument signature.
  return (error: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const appError = normalizeError(error);

    if (appError.statusCode >= 500) {
      const requestId = (req as Request & { id?: unknown }).id;
      log.error(
        {
          err: error,
          requestId: typeof requestId === "string" || typeof requestId === "number" ? requestId : undefined,
          method: req.method,
          url: req.originalUrl,
        },
        "Unhandled request error",
      );
    }

    if (res.headersSent) {
      res.end();
      return;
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
  };
}

/** Default error handler used when no custom logger is supplied. */
export const errorHandler: ErrorRequestHandler = createErrorHandler(defaultLogger);
