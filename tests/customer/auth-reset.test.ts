import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { verifyPassword } from "../../src/lib/password.js";
import { GENERIC_PASSWORD_RESET_MESSAGE } from "../../src/modules/auth/auth.service.js";
import { PasswordResetTokenModel } from "../../src/modules/auth/password-reset-token.model.js";
import { SessionModel } from "../../src/modules/auth/session.model.js";
import { UserModel } from "../../src/modules/users/user.model.js";
import {
  DEFAULT_PASSWORD,
  cookieHeader,
  cookiePair,
  createUserDirect,
  createUserWithSession,
  findSetCookie,
  loginRequest,
  requireCookie,
  toCookieJar,
  type CookieJar,
} from "../helpers/auth.js";
import { FakeEmailSender } from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const emailSender = new FakeEmailSender();
const app = createApp({ emailSender });

function extractToken(response: request.Response): string {
  const message = response.body.data.message as string;
  expect(message).toBe(GENERIC_PASSWORD_RESET_MESSAGE);
  const sent = emailSender.sent.at(-1);
  if (!sent) throw new Error("Expected a reset email to be sent.");
  const url = new URL(sent.resetUrl);
  const token = url.searchParams.get("token");
  if (!token) throw new Error("Expected a token in the reset URL.");
  return token;
}

function forgotPassword(email: string): request.Test {
  return request(app).post("/api/auth/forgot-password").send({ email });
}

function resetPassword(token: string, newPassword = "NewPassword2"): request.Test {
  return request(app).post("/api/auth/reset-password").send({ token, newPassword });
}

function meWithAccessCookie(jar: CookieJar): request.Test {
  return request(app).get("/api/auth/me").set("Cookie", cookieHeader(jar));
}

function refreshWithJar(jar: CookieJar): request.Test {
  return request(app)
    .post("/api/auth/refresh")
    .set("Cookie", cookiePair("nb_refresh_token", requireCookie(jar, "nb_refresh_token")));
}

describe("password reset", () => {
  beforeAll(async () => {
    await connectTestDatabase("auth_reset");
  });

  beforeEach(async () => {
    await clearTestDatabase();
    emailSender.sent.length = 0;
    emailSender.error = null;
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("POST /api/auth/forgot-password", () => {
    it("sends a single-use reset link for an active local account", async () => {
      const user = await createUserDirect({
        name: "Ayesha Rahman",
        email: "ayesha@example.com",
      });
      const startedAt = Date.now();

      const response = await forgotPassword("  AYESHA@Example.com ").expect(200);

      expect(response.body).toEqual({
        success: true,
        data: { message: GENERIC_PASSWORD_RESET_MESSAGE },
      });
      expect(emailSender.sent).toHaveLength(1);
      const sent = emailSender.sent[0];
      expect(sent).toMatchObject({
        to: "ayesha@example.com",
        name: "Ayesha Rahman",
        expiresInMinutes: 30,
      });
      const url = new URL(sent?.resetUrl ?? "");
      expect(url.origin).toBe("http://localhost:3000");
      expect(url.pathname).toBe("/reset-password");
      const token = url.searchParams.get("token") ?? "";
      expect(token).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.stringify(response.body)).not.toContain(token);

      const stored = await PasswordResetTokenModel.findOne({ user: user._id });
      expect(stored).not.toBeNull();
      expect(stored?.tokenHash).toMatch(/^[a-f0-9]{64}$/);
      expect(stored?.tokenHash).not.toBe(token);
      expect(stored?.usedAt).toBeNull();
      const ttl = (stored?.expiresAt.getTime() ?? 0) - startedAt;
      expect(ttl).toBeGreaterThan(29 * 60 * 1000);
      expect(ttl).toBeLessThanOrEqual(30 * 60 * 1000 + 5_000);
    });

    it("returns the same generic answer for unknown, Google-only, pending and inactive emails", async () => {
      await createUserDirect({
        email: "google@example.com",
        password: null,
        provider: "google",
        googleId: "google-sub-1",
      });
      await createUserDirect({ email: "pending@example.com", status: "pending" });
      await createUserDirect({ email: "inactive@example.com", status: "inactive" });

      for (const email of [
        "nobody@example.com",
        "google@example.com",
        "pending@example.com",
        "inactive@example.com",
      ]) {
        const response = await forgotPassword(email).expect(200);
        expect(response.body).toEqual({
          success: true,
          data: { message: GENERIC_PASSWORD_RESET_MESSAGE },
        });
      }

      expect(emailSender.sent).toHaveLength(0);
      expect(await PasswordResetTokenModel.countDocuments()).toBe(0);
    });

    it("only keeps the newest reset link usable", async () => {
      await createUserDirect({ email: "latest@example.com" });

      const first = await forgotPassword("latest@example.com").expect(200);
      const firstToken = extractToken(first);
      const second = await forgotPassword("latest@example.com").expect(200);
      const secondToken = extractToken(second);

      expect(firstToken).not.toBe(secondToken);
      expect(await PasswordResetTokenModel.countDocuments({ usedAt: null })).toBe(1);

      const stale = await resetPassword(firstToken).expect(400);
      expect(stale.body.error.code).toBe("INVALID_RESET_TOKEN");

      await resetPassword(secondToken).expect(200);
      await loginRequest(app, "latest@example.com", "NewPassword2").expect(200);
    });

    it("validates the submitted email address", async () => {
      const response = await forgotPassword("not-an-email").expect(422);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(response.body.error.details.issues).toEqual([
        expect.objectContaining({ path: "email" }),
      ]);
    });
  });

  describe("POST /api/auth/reset-password", () => {
    it("resets the password once, revokes sessions and clears auth cookies", async () => {
      const { user, cookies: jar } = await createUserWithSession(app, {
        email: "reset@example.com",
        name: "Reset User",
      });
      const secondLogin = await loginRequest(app, "reset@example.com").expect(200);
      const secondJar = toCookieJar(secondLogin);

      const forgot = await forgotPassword("reset@example.com").expect(200);
      const token = extractToken(forgot);

      expect(await SessionModel.countDocuments({ user: user._id, revokedAt: null })).toBe(2);

      const response = await resetPassword(token, "NewPassword2").expect(200);
      expect(response.body).toEqual({ success: true, data: { reset: true } });
      expect(findSetCookie(response, "nb_access_token")).toMatch(/^nb_access_token=;/);
      expect(findSetCookie(response, "nb_refresh_token")).toMatch(/^nb_refresh_token=;/);

      const updated = await UserModel.findById(user._id).select("+passwordHash");
      expect(updated?.tokenVersion).toBe(1);
      expect(updated?.passwordHash).not.toBe(user.passwordHash);
      expect(await verifyPassword("NewPassword2", updated?.passwordHash ?? "")).toBe(true);
      expect(await verifyPassword(DEFAULT_PASSWORD, updated?.passwordHash ?? "")).toBe(false);
      expect(await SessionModel.countDocuments({ user: user._id, revokedAt: null })).toBe(0);

      // All previously issued cookies stop working.
      await meWithAccessCookie(jar).expect(401);
      await meWithAccessCookie(secondJar).expect(401);
      await refreshWithJar(jar).expect(401);
      await refreshWithJar(secondJar).expect(401);

      // Old password no longer works; the new one does.
      await loginRequest(app, "reset@example.com", DEFAULT_PASSWORD).expect(401);
      await loginRequest(app, "reset@example.com", "NewPassword2").expect(200);
    });

    it("rejects a token that has already been used", async () => {
      await createUserDirect({ email: "once@example.com" });
      const forgot = await forgotPassword("once@example.com").expect(200);
      const token = extractToken(forgot);

      await resetPassword(token, "NewPassword2").expect(200);
      const replay = await resetPassword(token, "AnotherPass3").expect(400);
      expect(replay.body.error.code).toBe("INVALID_RESET_TOKEN");

      await loginRequest(app, "once@example.com", "NewPassword2").expect(200);
      await loginRequest(app, "once@example.com", "AnotherPass3").expect(401);
    });

    it("rejects expired and unknown tokens", async () => {
      const user = await createUserDirect({ email: "expired@example.com" });
      const forgot = await forgotPassword("expired@example.com").expect(200);
      const token = extractToken(forgot);

      await PasswordResetTokenModel.updateOne(
        { user: user._id },
        { $set: { expiresAt: new Date(Date.now() - 1000) } },
      );

      const expired = await resetPassword(token).expect(400);
      expect(expired.body.error.code).toBe("INVALID_RESET_TOKEN");

      const unknown = await resetPassword("a".repeat(64)).expect(400);
      expect(unknown.body.error.code).toBe("INVALID_RESET_TOKEN");
      await loginRequest(app, "expired@example.com", DEFAULT_PASSWORD).expect(200);
    });

    it("validates the new password policy and token presence", async () => {
      const weak = await resetPassword("a".repeat(64), "weak").expect(422);
      expect(weak.body.error.code).toBe("VALIDATION_ERROR");
      expect(weak.body.error.details.issues).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "newPassword" })]),
      );

      const missing = await request(app)
        .post("/api/auth/reset-password")
        .send({ newPassword: "NewPassword2" })
        .expect(422);
      expect(missing.body.error.details.issues).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "token" })]),
      );
    });
  });
});
