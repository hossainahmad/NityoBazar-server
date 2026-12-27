import type { NextFunction, Request, RequestHandler, Response } from "express";

import { AppError } from "../lib/app-error.js";

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function originFromReferer(referer: string | undefined): string | null {
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

/**
 * CSRF defence for state-changing requests (SameSite=Lax cookies alone do not
 * cover every browser/legacy edge). Unsafe methods are only accepted when the
 * Origin header — or, if absent, the Referer's origin — is an allowed origin.
 * Requests with neither header (curl, server-to-server) are not browser CSRF
 * vectors and are allowed through; authentication still applies separately.
 */
export function verifyRequestOrigin(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);

  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!UNSAFE_METHODS.has(req.method)) {
      next();
      return;
    }

    const origin = req.get("origin");
    if (origin) {
      if (allowed.has(origin)) {
        next();
        return;
      }
      throw new AppError(403, "ORIGIN_NOT_ALLOWED", "This request origin is not allowed.");
    }

    const referer = req.get("referer");
    if (referer) {
      const refererOrigin = originFromReferer(referer);
      if (refererOrigin && allowed.has(refererOrigin)) {
        next();
        return;
      }
      throw new AppError(403, "ORIGIN_NOT_ALLOWED", "This request origin is not allowed.");
    }

    next();
  };
}
