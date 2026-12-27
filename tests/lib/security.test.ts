import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";

import { env } from "../../src/config/env.js";
import { getDummyPasswordHash, hashPassword, verifyPassword } from "../../src/lib/password.js";
import { safeNextPath } from "../../src/lib/redirect.js";
import {
  hashToken,
  JWT_AUDIENCE,
  JWT_ISSUER,
  refreshTokenExpiresAt,
  safeEqualHex,
  safeEqualString,
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
} from "../../src/lib/tokens.js";

const USER_ID = "64b7f0c2a1b2c3d4e5f60718";
const SESSION_ID = "64b7f0c2a1b2c3d4e5f60719";

describe("password hashing", () => {
  it("hashes with bcrypt using the configured cost and verifies correctly", async () => {
    const hash = await hashPassword("CorrectHorse1");

    expect(hash).not.toContain("CorrectHorse1");
    expect(hash).toMatch(/^\$2[aby]\$10\$/);
    expect(hash).toHaveLength(60);
    await expect(verifyPassword("CorrectHorse1", hash)).resolves.toBe(true);
    await expect(verifyPassword("correcthorse1", hash)).resolves.toBe(false);
  });

  it("produces a different salt for every hash of the same password", async () => {
    const first = await hashPassword("SamePassword1");
    const second = await hashPassword("SamePassword1");

    expect(first).not.toBe(second);
    await expect(verifyPassword("SamePassword1", first)).resolves.toBe(true);
    await expect(verifyPassword("SamePassword1", second)).resolves.toBe(true);
  });

  it("provides a cached dummy hash that never verifies", async () => {
    const first = await getDummyPasswordHash();
    const second = await getDummyPasswordHash();

    expect(first).toBe(second);
    await expect(verifyPassword("anything-at-all", first)).resolves.toBe(false);
  });
});

describe("JWT tokens", () => {
  it("signs and verifies an access token with role, tokenVersion and session id", () => {
    const token = signAccessToken({
      userId: USER_ID,
      role: "manager",
      tokenVersion: 3,
      sessionId: SESSION_ID,
    });

    expect(verifyAccessToken(token)).toEqual({
      sub: USER_ID,
      role: "manager",
      tv: 3,
      sid: SESSION_ID,
      type: "access",
    });
    // Access tokens must never verify as refresh tokens.
    expect(verifyRefreshToken(token)).toBeNull();
  });

  it("signs and verifies a refresh token and rejects it as an access token", () => {
    const token = signRefreshToken({ userId: USER_ID, tokenVersion: 0, sessionId: SESSION_ID });

    expect(verifyRefreshToken(token)).toEqual({
      sub: USER_ID,
      tv: 0,
      sid: SESSION_ID,
      type: "refresh",
    });
    expect(verifyAccessToken(token)).toBeNull();
  });

  it("includes issuer, audience, algorithm and unique token ids", () => {
    const first = signAccessToken({
      userId: USER_ID,
      role: "customer",
      tokenVersion: 0,
      sessionId: SESSION_ID,
    });
    const second = signAccessToken({
      userId: USER_ID,
      role: "customer",
      tokenVersion: 0,
      sessionId: SESSION_ID,
    });

    const decoded = jwt.decode(first, { complete: true });
    expect(decoded?.header.alg).toBe("HS256");
    const payload = decoded?.payload as Record<string, unknown>;
    expect(payload.iss).toBe(JWT_ISSUER);
    expect(payload.aud).toBe(JWT_AUDIENCE);
    expect(typeof payload.exp).toBe("number");
    expect(typeof payload.jti).toBe("string");
    expect(first).not.toBe(second);
  });

  it("rejects expired, tampered and wrongly signed tokens", () => {
    const expired = signAccessToken({
      userId: USER_ID,
      role: "customer",
      tokenVersion: 0,
      sessionId: SESSION_ID,
      expiresInSeconds: -10,
    });
    expect(verifyAccessToken(expired)).toBeNull();

    const valid = signRefreshToken({ userId: USER_ID, tokenVersion: 0, sessionId: SESSION_ID });
    const [header, payload, signature = ""] = valid.split(".");
    const tamperedSignature = (signature.startsWith("A") ? "B" : "A") + signature.slice(1);
    const tampered = `${header}.${payload}.${tamperedSignature}`;
    expect(verifyRefreshToken(tampered)).toBeNull();

    const wrongSecret = jwt.sign(
      { sub: USER_ID, role: "admin", tv: 0, sid: SESSION_ID, type: "access" },
      "a-different-secret-that-is-long-enough-1234567890",
      { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: 300 },
    );
    expect(verifyAccessToken(wrongSecret)).toBeNull();

    const wrongType = jwt.sign(
      { sub: USER_ID, role: "customer", tv: 0, sid: SESSION_ID },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: 300 },
    );
    expect(verifyAccessToken(wrongType)).toBeNull();
  });

  it("rejects tokens with an unknown role or malformed claims", () => {
    const unknownRole = jwt.sign(
      { sub: USER_ID, role: "superadmin", tv: 0, sid: SESSION_ID, type: "access" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: 300 },
    );
    expect(verifyAccessToken(unknownRole)).toBeNull();

    const negativeVersion = jwt.sign(
      { sub: USER_ID, role: "customer", tv: -1, sid: SESSION_ID, type: "access" },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: 300 },
    );
    expect(verifyAccessToken(negativeVersion)).toBeNull();
  });

  it("hashes refresh tokens with SHA-256 and compares digests in constant time", () => {
    const token = "sample-refresh-token";
    const digest = hashToken(token);

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).toBe(digest);
    expect(hashToken("other")).not.toBe(digest);
    expect(safeEqualHex(digest, digest)).toBe(true);
    expect(safeEqualHex(digest, hashToken("other"))).toBe(false);
    expect(safeEqualHex("zz", "zz")).toBe(false);
    expect(safeEqualHex("", "")).toBe(false);
    expect(safeEqualString("state-value", "state-value")).toBe(true);
    expect(safeEqualString("state-value", "state-valuE")).toBe(false);
    expect(safeEqualString("short", "longer-value")).toBe(false);
  });

  it("computes refresh expiry from the configured TTL", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const expiry = refreshTokenExpiresAt(now);

    expect(expiry.toISOString()).toBe("2026-01-31T00:00:00.000Z");
  });
});

describe("safeNextPath", () => {
  it.each(["/", "/dashboard", "/orders?page=2", "/shop?q=rice#top", "  /checkout  "])(
    "allows relative path %s",
    (input) => {
      expect(safeNextPath(input)).toBe(input.trim());
    },
  );

  it.each([
    ["absolute URL", "https://evil.example/steal"],
    ["protocol-relative URL", "//evil.example/steal"],
    ["backslash URL", "/\\evil.example"],
    ["backslash inside path", "/dashboard\\..\\admin"],
    ["newline injection", "/dashboard\nSet-Cookie: x=1"],
    ["carriage return", "/dashboard\r\nLocation: https://evil.example"],
    ["tab control character", "/dash\tboard"],
    ["API namespace", "/api"],
    ["API route", "/api/auth/me"],
    ["API query", "/api?x=1"],
    ["Next internals", "/_next/static/chunks/app.js"],
    ["overlong path", `/${"a".repeat(300)}`],
    ["empty string", ""],
    ["relative without slash", "dashboard"],
    ["javascript scheme", "javascript:alert(1)"],
  ])("rejects %s and falls back to /", (_label, input) => {
    expect(safeNextPath(input)).toBe("/");
  });

  it("falls back for non-string values", () => {
    expect(safeNextPath(undefined)).toBe("/");
    expect(safeNextPath(null)).toBe("/");
    expect(safeNextPath(42)).toBe("/");
    expect(safeNextPath(["/dashboard"])).toBe("/");
    expect(safeNextPath({ next: "/dashboard" })).toBe("/");
  });
});
