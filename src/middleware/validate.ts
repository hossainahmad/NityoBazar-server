import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { ZodType } from "zod";

import { AppError } from "../lib/app-error.js";

export interface ValidationIssue {
  path: string;
  message: string;
  code: string;
}

export interface RequestValidationSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

export type ValidationSource = "body" | "query" | "params";

const SOURCES: readonly ValidationSource[] = ["body", "query", "params"];

/**
 * Validates and coerces the configured request parts with Zod. Parsed values
 * are stored on `req.validated` (never written back to `req.query`, which is a
 * read-only getter in Express 5). Invalid input → 422 VALIDATION_ERROR with a
 * stable `details.issues` list.
 */
export function validate(schemas: RequestValidationSchemas): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const validated: NonNullable<Request["validated"]> = { ...(req.validated ?? {}) };
    const issues: ValidationIssue[] = [];

    for (const source of SOURCES) {
      const schema = schemas[source];
      if (!schema) continue;

      const result = schema.safeParse(req[source]);
      if (!result.success) {
        for (const issue of result.error.issues) {
          issues.push({
            path: issue.path.map(String).join("."),
            message: issue.message,
            code: issue.code,
          });
        }
        continue;
      }

      validated[source] = result.data;
    }

    if (issues.length > 0) {
      throw new AppError(422, "VALIDATION_ERROR", "The request contains invalid data.", { issues });
    }

    req.validated = validated;
    next();
  };
}

/** Reads a validated request part with its inferred type. */
export function getValidated<T>(req: Request, source: ValidationSource): T {
  const value = req.validated?.[source];
  if (value === undefined) {
    throw new Error(`Request ${source} has not been validated by a validate() middleware.`);
  }
  return value as T;
}
