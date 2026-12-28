import { createHash, randomBytes } from "node:crypto";

import { Router, type Request, type Response } from "express";
import type { Logger } from "pino";

import { env } from "../../config/env.js";
import { AppError } from "../../lib/app-error.js";
import { sendSuccess } from "../../lib/api-response.js";
import type { EmailSender } from "../../lib/email-sender.js";
import {
  clearAuthCookies,
  clearOAuthStateCookie,
  OAUTH_STATE_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  setAuthCookies,
  setOAuthStateCookie,
} from "../../lib/cookies.js";
import { safeNextPath } from "../../lib/redirect.js";
import { safeEqualString } from "../../lib/tokens.js";
import { requireAuth } from "../../middleware/auth.js";
import { getValidated, validate } from "../../middleware/validate.js";
import {
  GoogleAuthError,
  loginUser,
  loginWithGoogle,
  logoutAllSessions,
  logoutSession,
  refreshAuthSession,
  registerUser,
  requestPasswordReset,
  resetPasswordWithToken,
  type SessionMeta,
} from "./auth.service.js";
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  type ForgotPasswordInput,
  type LoginInput,
  type RegisterInput,
  type ResetPasswordInput,
} from "./auth.validation.js";
import type { GoogleOAuthClient } from "./google-oauth.js";

export interface AuthRouterDeps {
  googleOAuth: GoogleOAuthClient;
  emailSender: EmailSender;
  logger?: Logger;
}

interface OAuthStatePayload {
  state: string;
  codeVerifier: string;
  next: string;
}

const OAUTH_STATE_COOKIE_MAX_LENGTH = 4096;
const MIN_PKCE_LENGTH = 16;

function requestMeta(req: Request): SessionMeta {
  return {
    userAgent: req.get("user-agent") ?? null,
    ip: req.ip ?? null,
  };
}

function readCookie(req: Request, name: string): string | undefined {
  const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
  const value = cookies?.[name];
  return typeof value === "string" ? value : undefined;
}

function encodeStateCookie(payload: OAuthStatePayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeStateCookie(value: string | undefined): OAuthStatePayload | null {
  if (!value || value.length > OAUTH_STATE_COOKIE_MAX_LENGTH) return null;

  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;

    const record = parsed as Record<string, unknown>;
    const { state, codeVerifier, next } = record;
    if (typeof state !== "string" || state.length < MIN_PKCE_LENGTH) return null;
    if (typeof codeVerifier !== "string" || codeVerifier.length < MIN_PKCE_LENGTH) return null;

    return { state, codeVerifier, next: safeNextPath(next) };
  } catch {
    return null;
  }
}

/** Redirects the browser back to the client login page with a stable error code. */
function redirectToLoginError(res: Response, code: string): void {
  const url = new URL("/login", env.CLIENT_ORIGIN);
  url.searchParams.set("error", code);
  res.redirect(302, url.toString());
}

function redirectToClientPath(res: Response, path: string): void {
  const url = new URL(safeNextPath(path), env.CLIENT_ORIGIN);
  res.redirect(302, url.toString());
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const { googleOAuth, emailSender, logger } = deps;
  const authRouter = Router();

  authRouter.post("/register", validate({ body: registerSchema }), async (req, res) => {
    const input = getValidated<RegisterInput>(req, "body");
    const result = await registerUser(input, requestMeta(req));

    if (result.tokens) {
      setAuthCookies(res, result.tokens);
    }

    sendSuccess(res, { user: result.user, requiresApproval: result.requiresApproval }, 201);
  });

  authRouter.post("/login", validate({ body: loginSchema }), async (req, res) => {
    const input = getValidated<LoginInput>(req, "body");
    const { user, tokens } = await loginUser(input, requestMeta(req));

    setAuthCookies(res, tokens);
    sendSuccess(res, { user });
  });

  authRouter.post("/refresh", async (req, res) => {
    try {
      const { user, tokens } = await refreshAuthSession(
        readCookie(req, REFRESH_COOKIE_NAME),
        requestMeta(req),
      );
      setAuthCookies(res, tokens);
      sendSuccess(res, { user });
    } catch (error) {
      clearAuthCookies(res);
      throw error;
    }
  });

  authRouter.post("/logout", async (req, res) => {
    await logoutSession(readCookie(req, REFRESH_COOKIE_NAME));
    clearAuthCookies(res);
    sendSuccess(res, { loggedOut: true });
  });

  authRouter.post("/logout-all", requireAuth, async (req, res) => {
    if (!req.user) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication is required.");
    }

    await logoutAllSessions(req.user.id);
    clearAuthCookies(res);
    sendSuccess(res, { loggedOut: true });
  });

  authRouter.get("/me", requireAuth, (req, res) => {
    sendSuccess(res, { user: req.user });
  });

  // --- Password reset -------------------------------------------------------

  authRouter.post(
    "/forgot-password",
    validate({ body: forgotPasswordSchema }),
    async (req, res) => {
      const input = getValidated<ForgotPasswordInput>(req, "body");
      const result = await requestPasswordReset(input, { emailSender, logger });
      sendSuccess(res, result);
    },
  );

  authRouter.post(
    "/reset-password",
    validate({ body: resetPasswordSchema }),
    async (req, res) => {
      const input = getValidated<ResetPasswordInput>(req, "body");
      await resetPasswordWithToken(input);
      clearAuthCookies(res);
      sendSuccess(res, { reset: true });
    },
  );

  // --- Google OAuth 2.0 (Authorization Code + PKCE) -------------------------

  authRouter.get("/google", (req, res) => {
    if (!googleOAuth.configured) {
      throw new AppError(503, "GOOGLE_OAUTH_NOT_CONFIGURED", "Google sign-in is not configured on this server.");
    }

    const next = safeNextPath(typeof req.query.next === "string" ? req.query.next : undefined);
    const state = randomBytes(32).toString("base64url");
    const codeVerifier = randomBytes(48).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");

    const authUrl = googleOAuth.buildAuthUrl({ state, codeChallenge });
    setOAuthStateCookie(res, encodeStateCookie({ state, codeVerifier, next }));
    res.redirect(302, authUrl);
  });

  authRouter.get("/google/callback", async (req, res) => {
    const stored = decodeStateCookie(readCookie(req, OAUTH_STATE_COOKIE_NAME));
    clearOAuthStateCookie(res);

    if (!googleOAuth.configured) {
      redirectToLoginError(res, "google_not_configured");
      return;
    }

    const providerError = typeof req.query.error === "string" ? req.query.error : undefined;
    if (providerError) {
      redirectToLoginError(res, providerError === "access_denied" ? "google_cancelled" : "google_auth_failed");
      return;
    }

    const code = typeof req.query.code === "string" ? req.query.code : undefined;
    const state = typeof req.query.state === "string" ? req.query.state : undefined;
    if (!code || !state || !stored || !safeEqualString(stored.state, state)) {
      redirectToLoginError(res, "oauth_state_invalid");
      return;
    }

    try {
      const profile = await googleOAuth.exchangeCode({ code, codeVerifier: stored.codeVerifier });
      const { tokens } = await loginWithGoogle(profile, requestMeta(req));

      setAuthCookies(res, tokens);
      redirectToClientPath(res, stored.next);
    } catch (error) {
      if (error instanceof GoogleAuthError) {
        redirectToLoginError(res, error.code);
        return;
      }

      logger?.warn(
        { error: error instanceof Error ? error.message : "Unknown Google OAuth error" },
        "Google OAuth callback failed",
      );
      redirectToLoginError(res, "google_auth_failed");
    }
  });

  return authRouter;
}
