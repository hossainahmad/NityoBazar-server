import { createHash } from "node:crypto";
import { Writable } from "node:stream";

import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { createLogger } from "../../src/config/logger.js";
import { hashToken, verifyAccessToken } from "../../src/lib/tokens.js";
import { OAUTH_STATE_COOKIE_NAME } from "../../src/lib/cookies.js";
import {
  GOOGLE_AUTH_ENDPOINT,
  createGoogleOAuthClient,
  type GoogleAuthUrlParams,
  type GoogleOAuthClient,
  type GoogleProfile,
  type GoogleTokenExchangeParams,
} from "../../src/modules/auth/google-oauth.js";
import { SessionModel } from "../../src/modules/auth/session.model.js";
import { UserModel } from "../../src/modules/users/user.model.js";
import {
  cookiePair,
  createUserDirect,
  findSetCookie,
  loginRequest,
  requireCookie,
  toCookieJar,
} from "../helpers/auth.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const CLIENT_ORIGIN = "http://localhost:3000";

interface OAuthStatePayload {
  state: string;
  codeVerifier: string;
  next: string;
}

function decodeStateCookie(value: string): OAuthStatePayload {
  return JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as OAuthStatePayload;
}

function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function defaultProfile(overrides: Partial<GoogleProfile> = {}): GoogleProfile {
  return {
    googleId: "google-sub-1001",
    email: "new.user@gmail.com",
    emailVerified: true,
    name: "New Google User",
    picture: "https://lh3.googleusercontent.com/a/new-user.jpg",
    ...overrides,
  };
}

class FakeGoogleOAuthClient implements GoogleOAuthClient {
  readonly configured: boolean;
  readonly authUrlCalls: GoogleAuthUrlParams[] = [];
  readonly exchangeCalls: GoogleTokenExchangeParams[] = [];
  profile: GoogleProfile = defaultProfile();
  exchangeError: Error | null = null;

  constructor(configured = true) {
    this.configured = configured;
  }

  buildAuthUrl(params: GoogleAuthUrlParams): string {
    this.authUrlCalls.push(params);
    const url = new URL(GOOGLE_AUTH_ENDPOINT);
    url.searchParams.set("state", params.state);
    url.searchParams.set("code_challenge", params.codeChallenge);
    return url.toString();
  }

  async exchangeCode(params: GoogleTokenExchangeParams): Promise<GoogleProfile> {
    this.exchangeCalls.push(params);
    if (this.exchangeError) throw this.exchangeError;
    return this.profile;
  }
}

describe("real Google OAuth client", () => {
  it("reports unconfigured without credentials and refuses to exchange codes offline", async () => {
    const missingBoth = createGoogleOAuthClient({ callbackUrl: "http://localhost:4000/api/auth/google/callback" });
    const missingSecret = createGoogleOAuthClient({
      clientId: "client-id.apps.googleusercontent.com",
      callbackUrl: "http://localhost:4000/api/auth/google/callback",
    });

    expect(missingBoth.configured).toBe(false);
    expect(missingSecret.configured).toBe(false);
    // No network call is attempted: the missing configuration fails explicitly.
    await expect(missingBoth.exchangeCode({ code: "abc", codeVerifier: "v".repeat(43) })).rejects.toThrow(
      "Google OAuth is not configured.",
    );
    await expect(missingSecret.exchangeCode({ code: "abc", codeVerifier: "v".repeat(43) })).rejects.toThrow(
      "Google OAuth is not configured.",
    );
  });

  it("builds a PKCE authorization URL targeting Google's OAuth endpoint", () => {
    const client = createGoogleOAuthClient({
      clientId: "client-id.apps.googleusercontent.com",
      clientSecret: "client-secret",
      callbackUrl: "http://localhost:4000/api/auth/google/callback",
    });
    expect(client.configured).toBe(true);

    const url = new URL(
      client.buildAuthUrl({ state: "state-value-1234567890", codeChallenge: "challenge-value" }),
    );

    expect(`${url.origin}${url.pathname}`).toBe(GOOGLE_AUTH_ENDPOINT);
    expect(url.searchParams.get("client_id")).toBe("client-id.apps.googleusercontent.com");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:4000/api/auth/google/callback");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("state")).toBe("state-value-1234567890");
    expect(url.searchParams.get("code_challenge")).toBe("challenge-value");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("prompt")).toBe("select_account");
  });
});

describe("Google OAuth routes", () => {
  let fake: FakeGoogleOAuthClient;
  let app: Express;

  beforeAll(async () => {
    await connectTestDatabase("google_oauth");
  });

  beforeEach(() => {
    fake = new FakeGoogleOAuthClient();
    app = createApp({ googleOAuth: fake });
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  /** Runs GET /api/auth/google and returns the state, verifier, cookie value and next path. */
  async function startFlow(next?: string): Promise<{
    stateValue: string;
    payload: OAuthStatePayload;
    location: URL;
  }> {
    const target = next === undefined ? "/api/auth/google" : `/api/auth/google?next=${encodeURIComponent(next)}`;
    const response = await request(app).get(target).expect(302);

    const stateCookieLine = findSetCookie(response, OAUTH_STATE_COOKIE_NAME);
    expect(stateCookieLine).toBeDefined();
    const stateValue = toCookieJar(response)[OAUTH_STATE_COOKIE_NAME];
    if (!stateValue) throw new Error("State cookie missing");

    const stateParams = fake.authUrlCalls.at(-1);
    if (!stateParams) throw new Error("buildAuthUrl was not called");

    return {
      stateValue,
      payload: decodeStateCookie(stateValue),
      location: new URL(String(response.headers.location)),
    };
  }

  function callback(query: string, stateCookie?: string): request.Test {
    const req = request(app).get(`/api/auth/google/callback${query}`);
    return stateCookie === undefined
      ? req
      : req.set("Cookie", cookiePair(OAUTH_STATE_COOKIE_NAME, stateCookie));
  }

  function redirectedError(response: request.Response): string | null {
    const location = new URL(String(response.headers.location));
    expect(`${location.origin}${location.pathname}`).toBe(`${CLIENT_ORIGIN}/login`);
    return location.searchParams.get("error");
  }

  describe("GET /api/auth/google", () => {
    it("returns 503 GOOGLE_OAUTH_NOT_CONFIGURED when credentials are missing", async () => {
      const unconfigured = new FakeGoogleOAuthClient(false);
      const unconfiguredApp = createApp({ googleOAuth: unconfigured });

      const response = await request(unconfiguredApp).get("/api/auth/google").expect(503);

      expect(response.body).toEqual({
        success: false,
        error: {
          code: "GOOGLE_OAUTH_NOT_CONFIGURED",
          message: "Google sign-in is not configured on this server.",
        },
      });
      expect(response.headers.location).toBeUndefined();
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(unconfigured.authUrlCalls).toHaveLength(0);
    });

    it("redirects to Google with PKCE and stores state in an httpOnly cookie", async () => {
      const { stateValue, payload, location } = await startFlow("/shop?q=rice#top");

      expect(location.origin + location.pathname).toBe(GOOGLE_AUTH_ENDPOINT);
      expect(location.searchParams.get("state")).toBe(payload.state);
      expect(location.searchParams.get("code_challenge")).toBe(pkceChallenge(payload.codeVerifier));
      expect(payload.next).toBe("/shop?q=rice#top");
      expect(payload.state).toMatch(/^[A-Za-z0-9_-]{32,}$/);
      expect(payload.codeVerifier).toMatch(/^[A-Za-z0-9_-]{64,}$/);

      // Cookie attributes: HttpOnly, Lax, scoped to the Google routes, 10-minute lifetime.
      const stateResponse = await request(app).get("/api/auth/google").expect(302);
      const line = findSetCookie(stateResponse, OAUTH_STATE_COOKIE_NAME);
      expect(line).toBeDefined();
      expect(line).toContain("HttpOnly");
      expect(line).toContain("SameSite=Lax");
      expect(line).toMatch(/Path=\/api\/auth\/google(;|$)/);
      expect(line).toContain("Max-Age=600");
      expect(line).not.toContain("Secure");
      expect(stateValue.length).toBeGreaterThan(0);
    });

    it("generates a fresh state and verifier for every sign-in attempt", async () => {
      const first = await startFlow();
      const second = await startFlow();

      expect(first.payload.state).not.toBe(second.payload.state);
      expect(first.payload.codeVerifier).not.toBe(second.payload.codeVerifier);
      expect(first.location.searchParams.get("state")).not.toBe(second.location.searchParams.get("state"));
    });

    it("sanitizes intended redirect paths and falls back to / for unsafe values", async () => {
      const unsafeInputs = [
        "https://evil.example/steal",
        "//evil.example/steal",
        "/api/auth/me",
        "/\\evil.example",
        "javascript:alert(1)",
        "",
      ];

      for (const input of unsafeInputs) {
        const { payload } = await startFlow(input);
        expect(payload.next, `next=${JSON.stringify(input)}`).toBe("/");
      }

      const safe = await startFlow("/orders/123?tab=items");
      expect(safe.payload.next).toBe("/orders/123?tab=items");
    });
  });

  describe("GET /api/auth/google/callback — successful sign-in", () => {
    it("provisions a new active customer, sets auth cookies and redirects to the intended path", async () => {
      const { stateValue, payload } = await startFlow("/shop?q=rice");

      const response = await callback(
        `?code=auth-code-123&state=${encodeURIComponent(payload.state)}`,
        stateValue,
      ).expect(302);

      // Redirect target is the validated intended path on the client origin.
      expect(response.headers.location).toBe(`${CLIENT_ORIGIN}/shop?q=rice`);

      // The state cookie is always cleared.
      const clearedState = findSetCookie(response, OAUTH_STATE_COOKIE_NAME);
      expect(clearedState).toMatch(/^nb_oauth_state=;/);
      expect(clearedState).toContain("Path=/api/auth/google");

      // Auth cookies are issued.
      const jar = toCookieJar(response);
      const accessToken = requireCookie(jar, "nb_access_token");
      const refreshToken = requireCookie(jar, "nb_refresh_token");

      // The exchange used the code verifier stored with the state.
      expect(fake.exchangeCalls).toEqual([{ code: "auth-code-123", codeVerifier: payload.codeVerifier }]);

      // A brand-new customer account was created with no local password.
      const user = await UserModel.findOne({ email: "new.user@gmail.com" }).select("+passwordHash");
      expect(user).not.toBeNull();
      expect(user).toMatchObject({
        name: "New Google User",
        role: "customer",
        status: "active",
        provider: "google",
        googleId: "google-sub-1001",
        photoUrl: "https://lh3.googleusercontent.com/a/new-user.jpg",
        passwordHash: null,
      });

      // A session stores only the refresh token hash.
      const session = await SessionModel.findOne({ user: user?._id });
      expect(session?.refreshTokenHash).toBe(hashToken(refreshToken));
      expect(session?.revokedAt).toBeNull();
      expect(verifyAccessToken(accessToken)).toMatchObject({
        sub: String(user?._id),
        role: "customer",
        sid: String(session?._id),
      });

      // Issued cookies authenticate subsequent requests.
      const me = await request(app)
        .get("/api/auth/me")
        .set("Cookie", cookiePair("nb_access_token", accessToken))
        .expect(200);
      expect(me.body.data.user).toMatchObject({
        email: "new.user@gmail.com",
        role: "customer",
        provider: "google",
        photoUrl: "https://lh3.googleusercontent.com/a/new-user.jpg",
      });

      // Google-only accounts cannot use password login.
      await loginRequest(app, "new.user@gmail.com", "Password1").expect(401);
    });

    it("redirects to the client root when no next path was supplied", async () => {
      const { stateValue, payload } = await startFlow();

      const response = await callback(
        `?code=code-root&state=${encodeURIComponent(payload.state)}`,
        stateValue,
      ).expect(302);

      expect(response.headers.location).toBe(`${CLIENT_ORIGIN}/`);
      expect(await UserModel.countDocuments({ email: "new.user@gmail.com" })).toBe(1);
    });

    it("falls back to the email local part or a generic name when Google sends no usable name", async () => {
      // Blank name, two-character local part → local part is used.
      fake.profile = defaultProfile({ googleId: "google-sub-ab", email: "ab@example.com", name: "   " });
      let flow = await startFlow();
      await callback(`?code=code-ab&state=${encodeURIComponent(flow.payload.state)}`, flow.stateValue).expect(302);
      const abUser = await UserModel.findOne({ email: "ab@example.com" });
      expect(abUser?.name).toBe("ab");

      // Missing name and a one-character local part → generic fallback name.
      fake.profile = defaultProfile({ googleId: "google-sub-x", email: "x@example.com", name: null });
      flow = await startFlow();
      await callback(`?code=code-x&state=${encodeURIComponent(flow.payload.state)}`, flow.stateValue).expect(302);
      const xUser = await UserModel.findOne({ email: "x@example.com" });
      expect(xUser?.name).toBe("NityoBazar User");
    });

    it("truncates oversized Google names and picture URLs to schema limits", async () => {
      fake.profile = defaultProfile({
        googleId: "google-sub-long",
        email: "long@example.com",
        name: "N".repeat(120),
        picture: `https://lh3.googleusercontent.com/${"p".repeat(600)}`,
      });
      const flow = await startFlow();

      await callback(`?code=code-long&state=${encodeURIComponent(flow.payload.state)}`, flow.stateValue).expect(302);

      const user = await UserModel.findOne({ email: "long@example.com" });
      expect(user?.name).toHaveLength(80);
      expect(user?.photoUrl).toHaveLength(500);
    });

    it("links an existing local account by verified email without changing its role or password", async () => {
      const local = await createUserDirect({
        name: "Local Name",
        email: "link@example.com",
        role: "customer",
        provider: "local",
      });
      fake.profile = defaultProfile({
        googleId: "google-sub-link",
        email: "LINK@Example.com",
        name: "Google Display Name",
        picture: "https://lh3.googleusercontent.com/a/linked.jpg",
      });
      const flow = await startFlow();

      const response = await callback(
        `?code=code-link&state=${encodeURIComponent(flow.payload.state)}`,
        flow.stateValue,
      ).expect(302);

      expect(response.headers.location).toBe(`${CLIENT_ORIGIN}/`);
      expect(requireCookie(toCookieJar(response), "nb_access_token")).toBeTruthy();
      expect(await UserModel.countDocuments()).toBe(1);

      const linked = await UserModel.findById(local._id).select("+passwordHash");
      expect(linked).toMatchObject({
        name: "Local Name",
        email: "link@example.com",
        role: "customer",
        status: "active",
        provider: "local",
        googleId: "google-sub-link",
        photoUrl: "https://lh3.googleusercontent.com/a/linked.jpg",
      });
      // The local password still works after linking.
      expect(linked?.passwordHash).toMatch(/^\$2[aby]\$/);
      await loginRequest(app, "link@example.com").expect(200);
    });

    it("keeps an existing local avatar when linking a Google account", async () => {
      const local = await createUserDirect({
        email: "avatar@example.com",
        photoUrl: "https://cdn.example.com/local-avatar.jpg",
      });
      fake.profile = defaultProfile({
        googleId: "google-sub-avatar",
        email: "avatar@example.com",
        picture: "https://lh3.googleusercontent.com/a/google-avatar.jpg",
      });
      const flow = await startFlow();

      await callback(`?code=code-avatar&state=${encodeURIComponent(flow.payload.state)}`, flow.stateValue).expect(302);

      const linked = await UserModel.findById(local._id);
      expect(linked?.googleId).toBe("google-sub-avatar");
      expect(linked?.photoUrl).toBe("https://cdn.example.com/local-avatar.jpg");
    });

    it("links to an unlinked local account even when the Google profile carries no picture", async () => {
      const local = await createUserDirect({ email: "nopic@example.com", photoUrl: null });
      fake.profile = defaultProfile({ googleId: "google-sub-nopic", email: "nopic@example.com", picture: null });
      const flow = await startFlow();

      await callback(`?code=code-nopic&state=${encodeURIComponent(flow.payload.state)}`, flow.stateValue).expect(302);

      const linked = await UserModel.findById(local._id);
      expect(linked?.googleId).toBe("google-sub-nopic");
      expect(linked?.photoUrl).toBeNull();
    });

    it("preserves an existing manager role on a linked Google sign-in", async () => {
      const manager = await createUserDirect({
        email: "manager@example.com",
        role: "manager",
        status: "active",
      });
      fake.profile = defaultProfile({ googleId: "google-sub-manager", email: "manager@example.com" });
      const flow = await startFlow();

      const response = await callback(
        `?code=code-manager&state=${encodeURIComponent(flow.payload.state)}`,
        flow.stateValue,
      ).expect(302);

      const accessToken = requireCookie(toCookieJar(response), "nb_access_token");
      expect(verifyAccessToken(accessToken)).toMatchObject({
        sub: String(manager._id),
        role: "manager",
      });
      const me = await request(app)
        .get("/api/auth/me")
        .set("Cookie", cookiePair("nb_access_token", accessToken))
        .expect(200);
      expect(me.body.data.user).toMatchObject({ role: "manager", provider: "local" });
    });

    it("reuses the same account on repeated Google sign-ins", async () => {
      fake.profile = defaultProfile({ googleId: "google-sub-repeat", email: "repeat@gmail.com" });

      const first = await startFlow();
      await callback(`?code=code-1&state=${encodeURIComponent(first.payload.state)}`, first.stateValue).expect(302);
      const second = await startFlow();
      await callback(`?code=code-2&state=${encodeURIComponent(second.payload.state)}`, second.stateValue).expect(302);

      const users = await UserModel.find({ email: "repeat@gmail.com" });
      expect(users).toHaveLength(1);
      expect(users[0]?.googleId).toBe("google-sub-repeat");
      expect(await SessionModel.countDocuments({ user: users[0]?._id })).toBe(2);
    });
  });

  describe("GET /api/auth/google/callback — rejected sign-ins", () => {
    it("rejects unverified Google emails without creating an account", async () => {
      fake.profile = defaultProfile({ googleId: "google-sub-unverified", email: "unverified@gmail.com", emailVerified: false });
      const flow = await startFlow();

      const response = await callback(
        `?code=code-unverified&state=${encodeURIComponent(flow.payload.state)}`,
        flow.stateValue,
      ).expect(302);

      expect(redirectedError(response)).toBe("google_email_unverified");
      expect(findSetCookie(response, "nb_access_token")).toBeUndefined();
      expect(findSetCookie(response, "nb_refresh_token")).toBeUndefined();
      expect(findSetCookie(response, OAUTH_STATE_COOKIE_NAME)).toMatch(/^nb_oauth_state=;/);
      expect(await UserModel.countDocuments()).toBe(0);
      expect(await SessionModel.countDocuments()).toBe(0);
    });

    it("rejects a manager whose account is still pending approval", async () => {
      await createUserDirect({
        email: "pending@example.com",
        role: "manager",
        status: "pending",
      });
      fake.profile = defaultProfile({ googleId: "google-sub-pending", email: "pending@example.com" });
      const flow = await startFlow();

      const response = await callback(
        `?code=code-pending&state=${encodeURIComponent(flow.payload.state)}`,
        flow.stateValue,
      ).expect(302);

      expect(redirectedError(response)).toBe("account_pending_approval");
      expect(findSetCookie(response, "nb_access_token")).toBeUndefined();
      expect(await SessionModel.countDocuments()).toBe(0);
      expect(await UserModel.countDocuments()).toBe(1);
    });

    it("rejects a deactivated account", async () => {
      await createUserDirect({ email: "inactive@gmail.com", status: "inactive" });
      fake.profile = defaultProfile({ googleId: "google-sub-inactive", email: "inactive@gmail.com" });
      const flow = await startFlow();

      const response = await callback(
        `?code=code-inactive&state=${encodeURIComponent(flow.payload.state)}`,
        flow.stateValue,
      ).expect(302);

      expect(redirectedError(response)).toBe("account_inactive");
      expect(findSetCookie(response, "nb_access_token")).toBeUndefined();
      expect(await SessionModel.countDocuments()).toBe(0);
    });

    it("rejects an email already linked to a different Google account", async () => {
      await createUserDirect({
        email: "conflict@example.com",
        provider: "google",
        googleId: "google-sub-owner",
        password: null,
      });
      await createUserDirect({ email: "other@gmail.com" });
      // Another account owns google-sub-other; this profile has a fresh sub but
      // presents an email that is already linked to google-sub-owner.
      fake.profile = defaultProfile({
        googleId: "google-sub-intruder",
        email: "conflict@example.com",
      });
      const flow = await startFlow();

      const response = await callback(
        `?code=code-conflict&state=${encodeURIComponent(flow.payload.state)}`,
        flow.stateValue,
      ).expect(302);

      expect(redirectedError(response)).toBe("google_account_conflict");
      expect(findSetCookie(response, "nb_access_token")).toBeUndefined();
      expect(await SessionModel.countDocuments()).toBe(0);
      const owner = await UserModel.findOne({ email: "conflict@example.com" });
      expect(owner?.googleId).toBe("google-sub-owner");
      expect(await UserModel.countDocuments()).toBe(2);
    });

    it("rejects a forged or missing OAuth state before exchanging the code", async () => {
      const flow = await startFlow();

      // State parameter does not match the value sealed in the cookie.
      const mismatch = await callback("?code=code-1&state=wrong-state-value", flow.stateValue).expect(302);
      expect(redirectedError(mismatch)).toBe("oauth_state_invalid");
      expect(findSetCookie(mismatch, OAUTH_STATE_COOKIE_NAME)).toMatch(/^nb_oauth_state=;/);

      // No state cookie at all.
      const noCookie = await callback(
        `?code=code-2&state=${encodeURIComponent(flow.payload.state)}`,
      ).expect(302);
      expect(redirectedError(noCookie)).toBe("oauth_state_invalid");

      // Cookie exists but is not a valid encoded payload.
      const garbageCookie = await callback(
        `?code=code-3&state=${encodeURIComponent(flow.payload.state)}`,
        "not-valid-base64-json",
      ).expect(302);
      expect(redirectedError(garbageCookie)).toBe("oauth_state_invalid");

      // Missing code.
      const noCode = await callback(
        `?state=${encodeURIComponent(flow.payload.state)}`,
        flow.stateValue,
      ).expect(302);
      expect(redirectedError(noCode)).toBe("oauth_state_invalid");

      // Missing state parameter.
      const noState = await callback("?code=code-4", flow.stateValue).expect(302);
      expect(redirectedError(noState)).toBe("oauth_state_invalid");

      expect(fake.exchangeCalls).toHaveLength(0);
      expect(await UserModel.countDocuments()).toBe(0);
    });

    it.each([
      ["access_denied", "google_cancelled"],
      ["server_error", "google_auth_failed"],
      ["temporarily_unavailable", "google_auth_failed"],
    ])("maps provider error %s to %s", async (providerError, expectedError) => {
      const response = await callback(`?error=${providerError}`).expect(302);

      expect(redirectedError(response)).toBe(expectedError);
      expect(findSetCookie(response, OAUTH_STATE_COOKIE_NAME)).toMatch(/^nb_oauth_state=;/);
      expect(findSetCookie(response, "nb_access_token")).toBeUndefined();
      expect(fake.exchangeCalls).toHaveLength(0);
    });

    it("redirects to google_not_configured when the callback arrives without credentials", async () => {
      const unconfigured = new FakeGoogleOAuthClient(false);
      const unconfiguredApp = createApp({ googleOAuth: unconfigured });

      const response = await request(unconfiguredApp)
        .get("/api/auth/google/callback?code=abc&state=some-state-value")
        .expect(302);

      expect(redirectedError(response)).toBe("google_not_configured");
      expect(findSetCookie(response, OAUTH_STATE_COOKIE_NAME)).toMatch(/^nb_oauth_state=;/);
      expect(findSetCookie(response, "nb_access_token")).toBeUndefined();
      expect(unconfigured.exchangeCalls).toHaveLength(0);
    });

    it("maps a failing token exchange to google_auth_failed and logs a warning", async () => {
      const lines: string[] = [];
      const destination = new Writable({
        write(chunk: Buffer | string, _encoding, callback) {
          lines.push(chunk.toString());
          callback();
        },
      });
      const log = createLogger({ level: "warn", destination });
      fake = new FakeGoogleOAuthClient();
      fake.exchangeError = new Error("Google token endpoint unreachable");
      app = createApp({ googleOAuth: fake, logger: log });
      const flow = await startFlow();

      const response = await callback(
        `?code=code-boom&state=${encodeURIComponent(flow.payload.state)}`,
        flow.stateValue,
      ).expect(302);

      expect(redirectedError(response)).toBe("google_auth_failed");
      expect(findSetCookie(response, "nb_access_token")).toBeUndefined();
      expect(findSetCookie(response, OAUTH_STATE_COOKIE_NAME)).toMatch(/^nb_oauth_state=;/);
      expect(await UserModel.countDocuments()).toBe(0);
      expect(await SessionModel.countDocuments()).toBe(0);

      const warn = lines
        .join("")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .find((entry) => entry.msg === "Google OAuth callback failed");
      expect(warn).toBeDefined();
      expect(warn?.error).toBe("Google token endpoint unreachable");
    });
  });
});
