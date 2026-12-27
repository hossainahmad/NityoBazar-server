import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { hashToken, verifyAccessToken, verifyRefreshToken } from "../../src/lib/tokens.js";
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
  registerRequest,
  requireCookie,
  toCookieJar,
  type CookieJar,
} from "../helpers/auth.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const app = createApp();

function clearCookiesOf(response: request.Response): { access?: string; refresh?: string } {
  return {
    access: findSetCookie(response, "nb_access_token"),
    refresh: findSetCookie(response, "nb_refresh_token"),
  };
}

function expectAuthCookiesCleared(response: request.Response): void {
  const cleared = clearCookiesOf(response);
  expect(cleared.access).toMatch(/^nb_access_token=;/);
  expect(cleared.refresh).toMatch(/^nb_refresh_token=;/);
  expect(cleared.access).toContain("Path=/");
  expect(cleared.refresh).toContain("Path=/api/auth");
  expect(cleared.access).toContain("HttpOnly");
}

function refreshWith(token: string | undefined): request.Test {
  const req = request(app).post("/api/auth/refresh");
  return token === undefined ? req : req.set("Cookie", cookiePair("nb_refresh_token", token));
}

function meWith(token: string): request.Test {
  return request(app).get("/api/auth/me").set("Cookie", cookiePair("nb_access_token", token));
}

describe("auth routes", () => {
  beforeAll(async () => {
    await connectTestDatabase("auth");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("POST /api/auth/register", () => {
    it("registers a customer, hashes the password, opens a session and sets secure cookies", async () => {
      const startedAt = Date.now();
      const response = await registerRequest(app, {
        name: "  Ayesha Rahman  ",
        email: " Ayesha@Example.COM ",
        photoUrl: "https://cdn.example.com/ayesha.jpg",
      }).expect(201);

      expect(response.body).toEqual({
        success: true,
        data: {
          user: {
            id: expect.any(String),
            name: "Ayesha Rahman",
            email: "ayesha@example.com",
            role: "customer",
            status: "active",
            provider: "local",
            photoUrl: "https://cdn.example.com/ayesha.jpg",
            phone: null,
            createdAt: expect.any(String),
          },
          requiresApproval: false,
        },
      });

      const userId = String(response.body.data.user.id);
      expect(userId).toMatch(/^[a-f\d]{24}$/);

      // Nothing sensitive is ever serialized back to the client.
      const serialized = JSON.stringify(response.body);
      expect(serialized).not.toContain("passwordHash");
      expect(serialized).not.toContain(DEFAULT_PASSWORD);
      expect(serialized).not.toContain("tokenVersion");
      expect(serialized).not.toContain("googleId");

      // Stored password is a bcrypt hash, never plaintext.
      const stored = await UserModel.findById(userId).select("+passwordHash");
      expect(stored?.passwordHash).toMatch(/^\$2[aby]\$10\$/);
      expect(stored?.passwordHash).not.toContain(DEFAULT_PASSWORD);
      expect(stored?.provider).toBe("local");
      expect(stored?.tokenVersion).toBe(0);

      // Cookie attributes: httpOnly, SameSite=Lax, scoped paths, no Secure in HTTP tests.
      const accessLine = findSetCookie(response, "nb_access_token");
      const refreshLine = findSetCookie(response, "nb_refresh_token");
      expect(accessLine).toBeDefined();
      expect(refreshLine).toBeDefined();
      expect(accessLine).toMatch(/^nb_access_token=eyJ/);
      expect(refreshLine).toMatch(/^nb_refresh_token=eyJ/);
      for (const line of [accessLine, refreshLine]) {
        expect(line).toContain("HttpOnly");
        expect(line).toContain("SameSite=Lax");
        expect(line).not.toContain("Secure");
      }
      expect(accessLine).toMatch(/Path=\/(;|$)/);
      expect(accessLine).toContain("Max-Age=900");
      expect(refreshLine).toMatch(/Path=\/api\/auth(;|$)/);
      expect(refreshLine).toContain("Max-Age=2592000");

      const jar = toCookieJar(response);
      const accessToken = requireCookie(jar, "nb_access_token");
      const refreshToken = requireCookie(jar, "nb_refresh_token");
      expect(accessToken).not.toBe(refreshToken);

      // A session row exists and stores only the refresh token's SHA-256 hash.
      const session = await SessionModel.findOne({ user: userId });
      expect(session).not.toBeNull();
      expect(session?.refreshTokenHash).toBe(hashToken(refreshToken));
      expect(session?.refreshTokenHash).not.toBe(refreshToken);
      expect(session?.refreshTokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(session?.revokedAt).toBeNull();
      expect(session?.replacedBy).toBeNull();
      expect(session?.expiresAt.getTime()).toBeGreaterThan(startedAt + 29 * 24 * 60 * 60 * 1000);

      // Token claims bind the session, user, role and tokenVersion.
      expect(verifyAccessToken(accessToken)).toEqual({
        sub: userId,
        role: "customer",
        tv: 0,
        sid: String(session?._id),
        type: "access",
      });
      expect(verifyRefreshToken(refreshToken)).toEqual({
        sub: userId,
        tv: 0,
        sid: String(session?._id),
        type: "refresh",
      });

      // The freshly issued cookie already authenticates /me.
      const me = await meWith(accessToken).expect(200);
      expect(me.body.data.user).toEqual(response.body.data.user);
    });

    it("defaults the role to customer and treats a blank photoUrl as absent", async () => {
      const response = await registerRequest(app, {
        email: "defaults@example.com",
        photoUrl: "   ",
      }).expect(201);

      expect(response.body.data.user).toMatchObject({
        role: "customer",
        status: "active",
        photoUrl: null,
      });
    });

    it("rejects a duplicate email regardless of case and creates no second account", async () => {
      await registerRequest(app, { email: "dup@example.com" }).expect(201);

      const duplicate = await registerRequest(app, { email: "DUP@Example.com" }).expect(409);

      expect(duplicate.body).toEqual({
        success: false,
        error: {
          code: "EMAIL_IN_USE",
          message: "An account with this email already exists.",
        },
      });
      expect(findSetCookie(duplicate, "nb_access_token")).toBeUndefined();
      expect(await UserModel.countDocuments()).toBe(1);
      // Only the session created by the first registration exists.
      expect(await SessionModel.countDocuments()).toBe(1);
    });

    it("never lets a visitor self-register as an administrator", async () => {
      const response = await registerRequest(app, { email: "boss@example.com", role: "admin" }).expect(422);

      expect(response.body.success).toBe(false);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(response.body.error.message).toBe("The request contains invalid data.");
      expect(response.body.error.details.issues).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "role", code: "invalid_value" })]),
      );
      expect(await UserModel.countDocuments()).toBe(0);
      expect(await SessionModel.countDocuments()).toBe(0);
    });

    it.each([
      ["too short", "Ab1", "Password must be at least 6 characters long."],
      ["without an uppercase letter", "password1", "Password must contain at least one uppercase letter."],
      ["without a lowercase letter", "PASSWORD1", "Password must contain at least one lowercase letter."],
      ["longer than 72 characters", `Aa${"a".repeat(71)}`, "Password must be at most 72 characters long."],
      ["longer than 72 UTF-8 bytes", `Aa${"é".repeat(36)}`, "Password must be at most 72 bytes long."],
    ])("enforces the password policy for a password %s", async (_label, password, message) => {
      const response = await registerRequest(app, { email: "weak@example.com", password }).expect(422);

      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      const issues = response.body.error.details.issues as { path: string; message: string; code: string }[];
      expect(issues).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "password", message })]),
      );
      expect(await UserModel.countDocuments()).toBe(0);
    });

    it("accepts a password exactly 72 characters long", async () => {
      const password = `Aa${"b".repeat(70)}`;
      const response = await registerRequest(app, { email: "edge@example.com", password }).expect(201);
      expect(response.body.data.user.role).toBe("customer");
    });

    it("creates manager registrations as pending with no session or cookies", async () => {
      const response = await registerRequest(app, {
        name: "Karim Manager",
        email: "manager@example.com",
        role: "manager",
      }).expect(201);

      expect(response.body).toEqual({
        success: true,
        data: {
          user: expect.objectContaining({
            name: "Karim Manager",
            email: "manager@example.com",
            role: "manager",
            status: "pending",
            provider: "local",
          }),
          requiresApproval: true,
        },
      });
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(await SessionModel.countDocuments()).toBe(0);

      const stored = await UserModel.findOne({ email: "manager@example.com" }).select("+passwordHash");
      expect(stored?.passwordHash).toMatch(/^\$2[aby]\$/);

      const login = await loginRequest(app, "manager@example.com").expect(403);
      expect(login.body).toEqual({
        success: false,
        error: {
          code: "ACCOUNT_PENDING_APPROVAL",
          message: "Your account is awaiting administrator approval.",
        },
      });
      expect(login.headers["set-cookie"]).toBeUndefined();
      expect(await SessionModel.countDocuments()).toBe(0);
    });

    it("validates name, email, password and photoUrl together", async () => {
      const response = await registerRequest(app, {
        name: "A",
        email: "not-an-email",
        password: "short",
        photoUrl: "ftp://example.com/photo.jpg",
      }).expect(422);

      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      const issues = response.body.error.details.issues as { path: string; message: string; code: string }[];
      const paths = issues.map((issue) => issue.path);
      expect(paths).toEqual(expect.arrayContaining(["name", "email", "password", "photoUrl"]));
      for (const issue of issues) {
        expect(typeof issue.message).toBe("string");
        expect(issue.message.length).toBeGreaterThan(0);
        expect(typeof issue.code).toBe("string");
      }
      expect(await UserModel.countDocuments()).toBe(0);
    });
  });

  describe("POST /api/auth/login", () => {
    it("signs in an active local account and issues a fresh session and cookies", async () => {
      const user = await createUserDirect({ name: "Login User", email: "login@example.com" });

      const response = await loginRequest(app, "  LOGIN@Example.com ", DEFAULT_PASSWORD).expect(200);

      expect(response.body).toEqual({
        success: true,
        data: {
          user: {
            id: user._id.toString(),
            name: "Login User",
            email: "login@example.com",
            role: "customer",
            status: "active",
            provider: "local",
            photoUrl: null,
            phone: null,
            createdAt: user.createdAt.toISOString(),
          },
        },
      });
      expect(JSON.stringify(response.body)).not.toContain("passwordHash");

      const jar = toCookieJar(response);
      const accessToken = requireCookie(jar, "nb_access_token");
      const refreshToken = requireCookie(jar, "nb_refresh_token");

      expect(await SessionModel.countDocuments({ user: user._id })).toBe(1);
      const session = await SessionModel.findOne({ user: user._id });
      expect(session?.refreshTokenHash).toBe(hashToken(refreshToken));
      expect(verifyAccessToken(accessToken)?.sub).toBe(user._id.toString());
      await meWith(accessToken).expect(200);
    });

    it("truncates oversized session metadata instead of storing it verbatim", async () => {
      const user = await createUserDirect({ email: "meta@example.com" });

      await loginRequest(app, user.email)
        .set("User-Agent", "U".repeat(400))
        .set("X-Forwarded-For", "203.0.113.10")
        .expect(200);

      const session = await SessionModel.findOne({ user: user._id });
      expect(session?.userAgent).toHaveLength(300);
      expect(session?.ip).toBe("203.0.113.10");
    });

    it("returns the same generic error for a wrong password and an unknown email", async () => {
      await createUserDirect({ email: "known@example.com" });

      const wrongPassword = await loginRequest(app, "known@example.com", "WrongPass1").expect(401);
      const unknownEmail = await loginRequest(app, "nobody@example.com", DEFAULT_PASSWORD).expect(401);

      const expected = {
        success: false,
        error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password." },
      };
      expect(wrongPassword.body).toEqual(expected);
      expect(unknownEmail.body).toEqual(expected);
      expect(wrongPassword.headers["set-cookie"]).toBeUndefined();
      expect(unknownEmail.headers["set-cookie"]).toBeUndefined();
      expect(await SessionModel.countDocuments()).toBe(0);
    });

    it("does not allow password login for Google-only accounts", async () => {
      await createUserDirect({
        email: "google-only@example.com",
        password: null,
        provider: "google",
        googleId: "google-sub-passwordless",
      });

      const response = await loginRequest(app, "google-only@example.com", DEFAULT_PASSWORD).expect(401);
      expect(response.body.error.code).toBe("INVALID_CREDENTIALS");
      expect(await SessionModel.countDocuments()).toBe(0);
    });

    it("rejects inactive accounts only after the password has been verified", async () => {
      await createUserDirect({ email: "inactive@example.com", status: "inactive" });

      const wrongPassword = await loginRequest(app, "inactive@example.com", "WrongPass1").expect(401);
      expect(wrongPassword.body.error.code).toBe("INVALID_CREDENTIALS");

      const correctPassword = await loginRequest(app, "inactive@example.com").expect(403);
      expect(correctPassword.body).toEqual({
        success: false,
        error: {
          code: "ACCOUNT_INACTIVE",
          message: "Your account has been deactivated. Please contact support.",
        },
      });
      expect(correctPassword.headers["set-cookie"]).toBeUndefined();
      expect(await SessionModel.countDocuments()).toBe(0);
    });

    it("requires both email and password", async () => {
      const response = await request(app).post("/api/auth/login").send({}).expect(422);

      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      const paths = (response.body.error.details.issues as { path: string }[]).map((issue) => issue.path);
      expect(paths).toEqual(expect.arrayContaining(["email", "password"]));
    });
  });

  describe("GET /api/auth/me", () => {
    it("returns 401 UNAUTHENTICATED without a cookie and rejects unusable tokens", async () => {
      const missing = await request(app).get("/api/auth/me").expect(401);
      expect(missing.body).toEqual({
        success: false,
        error: { code: "UNAUTHENTICATED", message: "Authentication is required." },
      });

      const garbage = await meWith("not-a-real-jwt").expect(401);
      expect(garbage.body).toEqual({
        success: false,
        error: {
          code: "INVALID_ACCESS_TOKEN",
          message: "Your session has expired or is no longer valid. Please sign in again.",
        },
      });
    });

    it("rejects a refresh token presented as the access token", async () => {
      const { cookies } = await createUserWithSession(app, { email: "swap@example.com" });

      const response = await meWith(requireCookie(cookies, "nb_refresh_token")).expect(401);
      expect(response.body.error.code).toBe("INVALID_ACCESS_TOKEN");
    });

    it("returns the authenticated user without sensitive fields", async () => {
      const { user, cookies } = await createUserWithSession(app, {
        name: "Me User",
        email: "me@example.com",
      });

      const response = await meWith(requireCookie(cookies, "nb_access_token")).expect(200);

      expect(response.body).toEqual({
        success: true,
        data: {
          user: {
            id: user._id.toString(),
            name: "Me User",
            email: "me@example.com",
            role: "customer",
            status: "active",
            provider: "local",
            photoUrl: null,
            phone: null,
            createdAt: user.createdAt.toISOString(),
          },
        },
      });
      const serialized = JSON.stringify(response.body);
      expect(serialized).not.toContain("passwordHash");
      expect(serialized).not.toContain("tokenVersion");
      expect(serialized).not.toContain("googleId");
    });

    it("authorizes from the database, not from the token claims", async () => {
      const { user, cookies } = await createUserWithSession(app, { email: "promoted@example.com" });
      const accessToken = requireCookie(cookies, "nb_access_token");
      expect(verifyAccessToken(accessToken)?.role).toBe("customer");

      await UserModel.updateOne({ _id: user._id }, { $set: { role: "manager" } });

      const response = await meWith(accessToken).expect(200);
      expect(response.body.data.user.role).toBe("manager");
    });

    it("rejects tokens whose user was deactivated, bumped or removed", async () => {
      const first = await createUserWithSession(app, { email: "bump@example.com" });
      await UserModel.updateOne({ _id: first.user._id }, { $inc: { tokenVersion: 1 } });
      await meWith(requireCookie(first.cookies, "nb_access_token")).expect(401);

      const second = await createUserWithSession(app, { email: "deactivated@example.com" });
      await UserModel.updateOne({ _id: second.user._id }, { $set: { status: "inactive" } });
      const inactive = await meWith(requireCookie(second.cookies, "nb_access_token")).expect(401);
      expect(inactive.body.error.code).toBe("INVALID_ACCESS_TOKEN");

      const third = await createUserWithSession(app, { email: "removed@example.com" });
      await UserModel.deleteOne({ _id: third.user._id });
      const removed = await meWith(requireCookie(third.cookies, "nb_access_token")).expect(401);
      expect(removed.body.error.code).toBe("INVALID_ACCESS_TOKEN");
    });
  });

  describe("POST /api/auth/refresh", () => {
    it("rotates the refresh token, revokes the old session and links it to its successor", async () => {
      const { user, cookies } = await createUserWithSession(app, { email: "rotate@example.com" });
      const oldAccess = requireCookie(cookies, "nb_access_token");
      const oldRefresh = requireCookie(cookies, "nb_refresh_token");
      const oldClaims = verifyRefreshToken(oldRefresh);
      expect(oldClaims).not.toBeNull();

      const response = await refreshWith(oldRefresh).expect(200);

      expect(response.body).toEqual({
        success: true,
        data: {
          user: expect.objectContaining({
            id: user._id.toString(),
            email: "rotate@example.com",
            role: "customer",
          }),
        },
      });
      expect(JSON.stringify(response.body)).not.toContain("passwordHash");

      const newJar = toCookieJar(response);
      const newAccess = requireCookie(newJar, "nb_access_token");
      const newRefresh = requireCookie(newJar, "nb_refresh_token");
      expect(newRefresh).not.toBe(oldRefresh);
      expect(newAccess).not.toBe(oldAccess);

      const newClaims = verifyRefreshToken(newRefresh);
      expect(newClaims).not.toBeNull();
      expect(newClaims?.sid).not.toBe(oldClaims?.sid);
      expect(newClaims?.sub).toBe(user._id.toString());
      expect(newClaims?.tv).toBe(0);
      expect(verifyAccessToken(newAccess)?.sid).toBe(newClaims?.sid);

      const sessions = await SessionModel.find({ user: user._id });
      expect(sessions).toHaveLength(2);
      const rotated = sessions.find((session) => session._id.toString() === oldClaims?.sid);
      const successor = sessions.find((session) => session._id.toString() === newClaims?.sid);
      expect(rotated?.revokedAt).toBeInstanceOf(Date);
      expect(rotated?.replacedBy?.toString()).toBe(newClaims?.sid);
      expect(successor?.revokedAt).toBeNull();
      expect(successor?.replacedBy).toBeNull();
      expect(successor?.refreshTokenHash).toBe(hashToken(newRefresh));

      // Both newly issued tokens work.
      await meWith(newAccess).expect(200);

      // The rotated token chain can keep rotating.
      const secondRotation = await refreshWith(newRefresh).expect(200);
      const thirdRefresh = requireCookie(toCookieJar(secondRotation), "nb_refresh_token");
      expect(verifyRefreshToken(thirdRefresh)?.sid).not.toBe(newClaims?.sid);
      const afterSecond = await SessionModel.findById(newClaims?.sid);
      expect(afterSecond?.revokedAt).toBeInstanceOf(Date);
      expect(afterSecond?.replacedBy?.toString()).toBe(verifyRefreshToken(thirdRefresh)?.sid);
    });

    it("detects refresh token reuse and revokes every session of the user", async () => {
      const { user, cookies } = await createUserWithSession(app, { email: "reuse@example.com" });
      const oldRefresh = requireCookie(cookies, "nb_refresh_token");

      const rotated = await refreshWith(oldRefresh).expect(200);
      const newRefresh = requireCookie(toCookieJar(rotated), "nb_refresh_token");

      const reuse = await refreshWith(oldRefresh).expect(401);
      expect(reuse.body).toEqual({
        success: false,
        error: {
          code: "INVALID_REFRESH_TOKEN",
          message: "Your session has expired. Please sign in again.",
        },
      });
      expectAuthCookiesCleared(reuse);

      // Reuse burns the whole family, including the legitimately rotated successor.
      const successorAttempt = await refreshWith(newRefresh).expect(401);
      expect(successorAttempt.body.error.code).toBe("INVALID_REFRESH_TOKEN");

      const sessions = await SessionModel.find({ user: user._id });
      expect(sessions.length).toBeGreaterThanOrEqual(2);
      expect(sessions.every((session) => session.revokedAt instanceof Date)).toBe(true);
    });

    it("rejects missing, malformed, wrong-type and tampered refresh tokens", async () => {
      const { user, cookies } = await createUserWithSession(app, { email: "badrefresh@example.com" });
      const refreshToken = requireCookie(cookies, "nb_refresh_token");
      const accessToken = requireCookie(cookies, "nb_access_token");

      const missing = await refreshWith(undefined).expect(401);
      expect(missing.body.error.code).toBe("INVALID_REFRESH_TOKEN");
      expectAuthCookiesCleared(missing);

      const garbage = await refreshWith("garbage-token").expect(401);
      expect(garbage.body.error.code).toBe("INVALID_REFRESH_TOKEN");
      expectAuthCookiesCleared(garbage);

      const wrongType = await refreshWith(accessToken).expect(401);
      expect(wrongType.body.error.code).toBe("INVALID_REFRESH_TOKEN");

      const [header, payload, signature = ""] = refreshToken.split(".");
      const tamperedSignature = (signature.startsWith("A") ? "B" : "A") + signature.slice(1);
      const tampered = await refreshWith(`${header}.${payload}.${tamperedSignature}`).expect(401);
      expect(tampered.body.error.code).toBe("INVALID_REFRESH_TOKEN");

      // A forged token fails signature verification before touching the session,
      // so the legitimate session is still usable.
      const stillValid = await refreshWith(refreshToken).expect(200);
      expect(toCookieJar(stillValid).nb_refresh_token).toBeDefined();
      const sessions = await SessionModel.find({ user: user._id });
      expect(sessions.some((session) => session.revokedAt === null)).toBe(true);
    });

    it("rejects an expired session", async () => {
      const { user, cookies } = await createUserWithSession(app, { email: "expired@example.com" });

      await SessionModel.updateMany(
        { user: user._id },
        { $set: { expiresAt: new Date(Date.now() - 60_000) } },
      );

      const response = await refreshWith(requireCookie(cookies, "nb_refresh_token")).expect(401);
      expect(response.body.error.code).toBe("INVALID_REFRESH_TOKEN");
      expectAuthCookiesCleared(response);
    });

    it("rejects refresh for a deactivated user, bumped token version or deleted session", async () => {
      const deactivated = await createUserWithSession(app, { email: "ref-inactive@example.com" });
      await UserModel.updateOne({ _id: deactivated.user._id }, { $set: { status: "inactive" } });
      await refreshWith(requireCookie(deactivated.cookies, "nb_refresh_token")).expect(401);
      const deactivatedSessions = await SessionModel.find({ user: deactivated.user._id });
      expect(deactivatedSessions.every((session) => session.revokedAt instanceof Date)).toBe(true);

      const bumped = await createUserWithSession(app, { email: "ref-bumped@example.com" });
      await UserModel.updateOne({ _id: bumped.user._id }, { $inc: { tokenVersion: 1 } });
      await refreshWith(requireCookie(bumped.cookies, "nb_refresh_token")).expect(401);

      const removed = await createUserWithSession(app, { email: "ref-removed@example.com" });
      await SessionModel.deleteMany({ user: removed.user._id });
      const missingSession = await refreshWith(requireCookie(removed.cookies, "nb_refresh_token")).expect(401);
      expect(missingSession.body.error.code).toBe("INVALID_REFRESH_TOKEN");
    });
  });

  describe("POST /api/auth/logout", () => {
    it("revokes the presented session, clears auth cookies and is idempotent", async () => {
      const { user, cookies } = await createUserWithSession(app, { email: "logout@example.com" });
      const refreshToken = requireCookie(cookies, "nb_refresh_token");

      const response = await request(app).post("/api/auth/logout").set("Cookie", cookieHeader(cookies)).expect(200);
      expect(response.body).toEqual({ success: true, data: { loggedOut: true } });
      expectAuthCookiesCleared(response);

      const session = await SessionModel.findOne({ user: user._id });
      expect(session?.revokedAt).toBeInstanceOf(Date);
      expect(await SessionModel.countDocuments({ user: user._id, revokedAt: null })).toBe(0);

      // The revoked refresh token can no longer mint sessions.
      await refreshWith(refreshToken).expect(401);

      // Calling logout again without a cookie or with the already-revoked cookie succeeds.
      const noCookie = await request(app).post("/api/auth/logout").expect(200);
      expect(noCookie.body).toEqual({ success: true, data: { loggedOut: true } });
      expectAuthCookiesCleared(noCookie);

      const alreadyRevoked = await request(app)
        .post("/api/auth/logout")
        .set("Cookie", cookiePair("nb_refresh_token", refreshToken))
        .expect(200);
      expect(alreadyRevoked.body).toEqual({ success: true, data: { loggedOut: true } });

      const garbage = await request(app)
        .post("/api/auth/logout")
        .set("Cookie", cookiePair("nb_refresh_token", "not-a-jwt"))
        .expect(200);
      expect(garbage.body).toEqual({ success: true, data: { loggedOut: true } });
    });

    it("only revokes the session that is logging out", async () => {
      const user = await createUserDirect({ email: "multi@example.com" });
      const firstLogin = await loginRequest(app, user.email).expect(200);
      const secondLogin = await loginRequest(app, user.email).expect(200);
      const firstJar = toCookieJar(firstLogin);
      const secondJar = toCookieJar(secondLogin);

      await request(app).post("/api/auth/logout").set("Cookie", cookieHeader(firstJar)).expect(200);

      const firstClaims = verifyRefreshToken(requireCookie(firstJar, "nb_refresh_token"));
      const secondClaims = verifyRefreshToken(requireCookie(secondJar, "nb_refresh_token"));
      expect(await SessionModel.countDocuments({ user: user._id })).toBe(2);
      expect((await SessionModel.findById(firstClaims?.sid))?.revokedAt).toBeInstanceOf(Date);
      expect((await SessionModel.findById(secondClaims?.sid))?.revokedAt).toBeNull();

      // The other session keeps working untouched.
      await meWith(requireCookie(secondJar, "nb_access_token")).expect(200);
      const refreshed = await refreshWith(requireCookie(secondJar, "nb_refresh_token")).expect(200);
      expect(verifyRefreshToken(requireCookie(toCookieJar(refreshed), "nb_refresh_token"))?.sid).not.toBe(
        secondClaims?.sid,
      );
    });
  });

  describe("POST /api/auth/logout-all", () => {
    it("requires authentication", async () => {
      const response = await request(app).post("/api/auth/logout-all").expect(401);
      expect(response.body).toEqual({
        success: false,
        error: { code: "UNAUTHENTICATED", message: "Authentication is required." },
      });
    });

    it("bumps tokenVersion, revokes every session and invalidates all outstanding tokens", async () => {
      const user = await createUserDirect({ email: "logout-all@example.com" });
      const jarA: CookieJar = toCookieJar(await loginRequest(app, user.email).expect(200));
      const jarB: CookieJar = toCookieJar(await loginRequest(app, user.email).expect(200));
      expect(await SessionModel.countDocuments({ user: user._id, revokedAt: null })).toBe(2);

      const response = await request(app)
        .post("/api/auth/logout-all")
        .set("Cookie", cookieHeader(jarA))
        .expect(200);
      expect(response.body).toEqual({ success: true, data: { loggedOut: true } });
      expectAuthCookiesCleared(response);

      const updated = await UserModel.findById(user._id);
      expect(updated?.tokenVersion).toBe(1);
      const sessions = await SessionModel.find({ user: user._id });
      expect(sessions).toHaveLength(2);
      expect(sessions.every((session) => session.revokedAt instanceof Date)).toBe(true);

      // Existing access tokens for both sessions are rejected immediately.
      for (const jar of [jarA, jarB]) {
        const me = await meWith(requireCookie(jar, "nb_access_token")).expect(401);
        expect(me.body.error.code).toBe("INVALID_ACCESS_TOKEN");
        const refresh = await refreshWith(requireCookie(jar, "nb_refresh_token")).expect(401);
        expect(refresh.body.error.code).toBe("INVALID_REFRESH_TOKEN");
      }

      // Signing in again issues tokens bound to the new tokenVersion.
      const newLogin = await loginRequest(app, user.email).expect(200);
      const newJar = toCookieJar(newLogin);
      const newAccess = requireCookie(newJar, "nb_access_token");
      expect(verifyAccessToken(newAccess)?.tv).toBe(1);
      expect(verifyRefreshToken(requireCookie(newJar, "nb_refresh_token"))?.tv).toBe(1);
      await meWith(newAccess).expect(200);
      await refreshWith(requireCookie(newJar, "nb_refresh_token")).expect(200);
    });
  });
});
