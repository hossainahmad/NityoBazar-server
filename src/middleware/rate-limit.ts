import { rateLimit, type RateLimitRequestHandler } from "express-rate-limit";
import type { Request } from "express";

import { env } from "../config/env.js";
import type { ApiFailure } from "../lib/api-response.js";

export interface RateLimitRule {
  windowMs: number;
  limit: number;
}

/**
 * Per-limiter overrides used by tests (or deployments that need different
 * values at runtime). `false` disables a limiter entirely.
 */
export interface RateLimitOptions {
  global?: RateLimitRule | false;
  auth?: RateLimitRule | false;
  upload?: RateLimitRule | false;
  ai?: RateLimitRule | false;
}

export interface RateLimiters {
  global: RateLimitRequestHandler | null;
  auth: RateLimitRequestHandler | null;
  upload: RateLimitRequestHandler | null;
  ai: RateLimitRequestHandler | null;
}

const HEALTH_PATH = /^\/api\/health\/?(\?.*)?$/;

function buildLimiter(rule: RateLimitRule, skip?: (req: Request) => boolean): RateLimitRequestHandler {
  return rateLimit({
    windowMs: rule.windowMs,
    limit: rule.limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    ...(skip ? { skip } : {}),
    handler(_req, res) {
      const body: ApiFailure = {
        success: false,
        error: {
          code: "RATE_LIMITED",
          message: "Too many requests. Please try again later.",
        },
      };
      res.status(429).json(body);
    },
  });
}

/**
 * Builds the three rate limiters from environment defaults plus optional
 * overrides: a global `/api` limiter (health probes skipped), a stricter auth
 * limiter for `/api/auth`, and an upload limiter for image uploads.
 */
export function createRateLimiters(overrides: RateLimitOptions = {}): RateLimiters {
  const windowMs = env.RATE_LIMIT_WINDOW_MINUTES * 60 * 1000;

  const resolve = (override: RateLimitRule | false | undefined, defaultLimit: number): RateLimitRule | null => {
    if (override === false) return null;
    return override ?? { windowMs, limit: defaultLimit };
  };

  const globalRule = resolve(overrides.global, env.RATE_LIMIT_MAX);
  const authRule = resolve(overrides.auth, env.AUTH_RATE_LIMIT_MAX);
  const uploadRule = resolve(overrides.upload, env.UPLOAD_RATE_LIMIT_MAX);
  const aiRule = resolve(overrides.ai, env.AI_RATE_LIMIT_MAX);

  return {
    global: globalRule ? buildLimiter(globalRule, (req) => HEALTH_PATH.test(req.originalUrl)) : null,
    auth: authRule ? buildLimiter(authRule) : null,
    upload: uploadRule ? buildLimiter(uploadRule) : null,
    ai: aiRule ? buildLimiter(aiRule) : null,
  };
}
