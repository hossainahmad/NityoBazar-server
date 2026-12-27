import type { CookieOptions, Response } from "express";

import { cookieSecure, env } from "../config/env.js";

export const ACCESS_COOKIE_NAME = "nb_access_token";
export const REFRESH_COOKIE_NAME = "nb_refresh_token";
export const OAUTH_STATE_COOKIE_NAME = "nb_oauth_state";

/** The refresh cookie is only sent to auth endpoints (refresh, logout, Google). */
export const REFRESH_COOKIE_PATH = "/api/auth";
export const OAUTH_STATE_COOKIE_PATH = "/api/auth/google";
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

function baseCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: cookieSecure,
    sameSite: "lax",
  };
}

export function accessCookieOptions(): CookieOptions {
  return {
    ...baseCookieOptions(),
    path: "/",
    maxAge: env.ACCESS_TOKEN_TTL_MINUTES * 60 * 1000,
  };
}

export function refreshCookieOptions(): CookieOptions {
  return {
    ...baseCookieOptions(),
    path: REFRESH_COOKIE_PATH,
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  };
}

export function setAuthCookies(
  res: Response,
  tokens: { accessToken: string; refreshToken: string },
): void {
  res.cookie(ACCESS_COOKIE_NAME, tokens.accessToken, accessCookieOptions());
  res.cookie(REFRESH_COOKIE_NAME, tokens.refreshToken, refreshCookieOptions());
}

export function clearAuthCookies(res: Response): void {
  res.clearCookie(ACCESS_COOKIE_NAME, { ...baseCookieOptions(), path: "/" });
  res.clearCookie(REFRESH_COOKIE_NAME, { ...baseCookieOptions(), path: REFRESH_COOKIE_PATH });
}

export function setOAuthStateCookie(res: Response, value: string): void {
  res.cookie(OAUTH_STATE_COOKIE_NAME, value, {
    ...baseCookieOptions(),
    path: OAUTH_STATE_COOKIE_PATH,
    maxAge: OAUTH_STATE_TTL_MS,
  });
}

export function clearOAuthStateCookie(res: Response): void {
  res.clearCookie(OAUTH_STATE_COOKIE_NAME, {
    ...baseCookieOptions(),
    path: OAUTH_STATE_COOKIE_PATH,
  });
}
