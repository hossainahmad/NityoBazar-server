import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import jwt from "jsonwebtoken";

import { env } from "../config/env.js";
import { USER_ROLES, type UserRole } from "../modules/users/user.model.js";

export const JWT_ISSUER = "nityobazar-api";
export const JWT_AUDIENCE = "nityobazar-client";
const JWT_ALGORITHM = "HS256";

export interface AccessTokenClaims {
  sub: string;
  role: UserRole;
  /** User.tokenVersion at issue time; bumped to invalidate every token. */
  tv: number;
  /** Session id the token belongs to. */
  sid: string;
  type: "access";
}

export interface RefreshTokenClaims {
  sub: string;
  tv: number;
  sid: string;
  type: "refresh";
}

export interface SignAccessTokenInput {
  userId: string;
  role: UserRole;
  tokenVersion: number;
  sessionId: string;
  /** Test-only override; defaults to ACCESS_TOKEN_TTL_MINUTES. */
  expiresInSeconds?: number;
}

export interface SignRefreshTokenInput {
  userId: string;
  tokenVersion: number;
  sessionId: string;
  /** Test-only override; defaults to REFRESH_TOKEN_TTL_DAYS. */
  expiresInSeconds?: number;
}

export function signAccessToken(input: SignAccessTokenInput): string {
  const payload: AccessTokenClaims = {
    sub: input.userId,
    role: input.role,
    tv: input.tokenVersion,
    sid: input.sessionId,
    type: "access",
  };

  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    algorithm: JWT_ALGORITHM,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    expiresIn: input.expiresInSeconds ?? env.ACCESS_TOKEN_TTL_MINUTES * 60,
    jwtid: randomUUID(),
  });
}

export function signRefreshToken(input: SignRefreshTokenInput): string {
  const payload: RefreshTokenClaims = {
    sub: input.userId,
    tv: input.tokenVersion,
    sid: input.sessionId,
    type: "refresh",
  };

  return jwt.sign(payload, env.JWT_REFRESH_SECRET, {
    algorithm: JWT_ALGORITHM,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    expiresIn: input.expiresInSeconds ?? env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60,
    jwtid: randomUUID(),
  });
}

function decodeAndVerify(token: string, secret: string): Record<string, unknown> | null {
  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: [JWT_ALGORITHM],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });

    if (typeof decoded !== "object" || decoded === null) return null;
    return decoded as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readCommonClaims(payload: Record<string, unknown>): {
  sub: string;
  sid: string;
  tv: number;
} | null {
  const { sub, sid, tv } = payload;
  if (typeof sub !== "string" || sub.length === 0) return null;
  if (typeof sid !== "string" || sid.length === 0) return null;
  if (typeof tv !== "number" || !Number.isInteger(tv) || tv < 0) return null;
  return { sub, sid, tv };
}

/** Returns the verified access claims, or null for any invalid/expired token. */
export function verifyAccessToken(token: string): AccessTokenClaims | null {
  const payload = decodeAndVerify(token, env.JWT_ACCESS_SECRET);
  if (!payload || payload.type !== "access") return null;

  const common = readCommonClaims(payload);
  if (!common) return null;

  const { role } = payload;
  if (typeof role !== "string" || !(USER_ROLES as readonly string[]).includes(role)) return null;

  return { ...common, role: role as UserRole, type: "access" };
}

/** Returns the verified refresh claims, or null for any invalid/expired token. */
export function verifyRefreshToken(token: string): RefreshTokenClaims | null {
  const payload = decodeAndVerify(token, env.JWT_REFRESH_SECRET);
  if (!payload || payload.type !== "refresh") return null;

  const common = readCommonClaims(payload);
  if (!common) return null;

  return { ...common, type: "refresh" };
}

/** SHA-256 hex digest used to store refresh tokens without keeping the raw value. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Constant-time comparison for two hex-encoded digests of equal length. */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** Constant-time comparison for two arbitrary strings (e.g. OAuth state values). */
export function safeEqualString(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Absolute expiry timestamp for a refresh token / session issued now. */
export function refreshTokenExpiresAt(now: Date = new Date()): Date {
  return new Date(now.getTime() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
}
