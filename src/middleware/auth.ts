import type { NextFunction, Request, RequestHandler, Response } from "express";

import { AppError } from "../lib/app-error.js";
import { ACCESS_COOKIE_NAME } from "../lib/cookies.js";
import { verifyAccessToken } from "../lib/tokens.js";
import { UserModel, type UserRole } from "../modules/users/user.model.js";
import { toPublicUser } from "../modules/users/user.presenter.js";

const SESSION_INVALID_MESSAGE = "Your session has expired or is no longer valid. Please sign in again.";

/**
 * Requires a valid access-token cookie backed by an active user in MongoDB.
 * The user is reloaded on every request so role, status and tokenVersion
 * changes take effect immediately (never trusting claims alone).
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token: unknown = req.cookies?.[ACCESS_COOKIE_NAME];

  if (typeof token !== "string" || token.length === 0) {
    throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
  }

  const claims = verifyAccessToken(token);
  if (!claims) {
    throw new AppError(401, "INVALID_ACCESS_TOKEN", SESSION_INVALID_MESSAGE);
  }

  const user = await UserModel.findById(claims.sub).lean();
  if (!user || user.status !== "active" || user.tokenVersion !== claims.tv) {
    throw new AppError(401, "INVALID_ACCESS_TOKEN", SESSION_INVALID_MESSAGE);
  }

  req.user = toPublicUser(user);
  next();
}

/** Requires the authenticated user (set by requireAuth) to hold one of the roles. */
export function requireRole(...roles: UserRole[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
    }

    if (!roles.includes(req.user.role)) {
      throw new AppError(403, "FORBIDDEN", "You do not have permission to perform this action.");
    }

    next();
  };
}
