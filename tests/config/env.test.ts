import { describe, expect, it, vi } from "vitest";

import { allowedOrigins, cookieSecure, env, parseEnv } from "../../src/config/env.js";

const ACCESS_SECRET = "a".repeat(48);
const REFRESH_SECRET = "b".repeat(48);

function validSource(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    MONGODB_URI: "mongodb://127.0.0.1:27017/nityobazar",
    JWT_ACCESS_SECRET: ACCESS_SECRET,
    JWT_REFRESH_SECRET: REFRESH_SECRET,
    ...overrides,
  };
}

function expectInvalid(source: NodeJS.ProcessEnv): void {
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    expect(() => parseEnv(source)).toThrow("Invalid environment configuration");
  } finally {
    spy.mockRestore();
  }
}

describe("environment validation", () => {
  it("applies documented defaults for a minimal valid environment", () => {
    const parsed = parseEnv(validSource());

    expect(parsed).toMatchObject({
      NODE_ENV: "development",
      PORT: 4000,
      CLIENT_ORIGIN: "http://localhost:3000",
      API_PUBLIC_URL: "http://localhost:4000",
      LOG_LEVEL: "info",
      ACCESS_TOKEN_TTL_MINUTES: 15,
      REFRESH_TOKEN_TTL_DAYS: 30,
      BCRYPT_ROUNDS: 12,
      GOOGLE_CALLBACK_URL: "http://localhost:4000/api/auth/google/callback",
      DELIVERY_FEE_POISHA: 6000,
      FREE_DELIVERY_THRESHOLD_POISHA: 150000,
      RATE_LIMIT_WINDOW_MINUTES: 15,
      RATE_LIMIT_MAX: 300,
      AUTH_RATE_LIMIT_MAX: 30,
      UPLOAD_RATE_LIMIT_MAX: 40,
      AI_RATE_LIMIT_MAX: 20,
      GEMINI_MODEL: "gemini-3.5-flash-lite",
      AI_DAILY_MESSAGE_LIMIT: 30,
    });
    expect(parsed.COOKIE_SECURE).toBeUndefined();
    expect(parsed.GEMINI_API_KEY).toBeUndefined();
    expect(parsed.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(parsed.GOOGLE_CLIENT_SECRET).toBeUndefined();
    expect(parsed.CLOUDINARY_CLOUD_NAME).toBeUndefined();
    expect(parsed.CLOUDINARY_API_KEY).toBeUndefined();
    expect(parsed.CLOUDINARY_API_SECRET).toBeUndefined();
    expect(parsed.STRIPE_SECRET_KEY).toBeUndefined();
    expect(parsed.STRIPE_WEBHOOK_SECRET).toBeUndefined();
  });

  it.each([
    ["missing MONGODB_URI", validSource({ MONGODB_URI: undefined })],
    ["non-MongoDB MONGODB_URI", validSource({ MONGODB_URI: "postgres://localhost/db" })],
    ["short JWT_ACCESS_SECRET", validSource({ JWT_ACCESS_SECRET: "short" })],
    ["short JWT_REFRESH_SECRET", validSource({ JWT_REFRESH_SECRET: "short" })],
    ["identical access and refresh secrets", validSource({ JWT_REFRESH_SECRET: ACCESS_SECRET })],
    ["BCRYPT_ROUNDS below 10", validSource({ BCRYPT_ROUNDS: "8" })],
    ["BCRYPT_ROUNDS above 14", validSource({ BCRYPT_ROUNDS: "15" })],
    ["non-integer BCRYPT_ROUNDS", validSource({ BCRYPT_ROUNDS: "12.5" })],
    ["invalid LOG_LEVEL", validSource({ LOG_LEVEL: "verbose" })],
    ["malformed COOKIE_SECURE", validSource({ COOKIE_SECURE: "yes" })],
    ["malformed GOOGLE_CALLBACK_URL", validSource({ GOOGLE_CALLBACK_URL: "not-a-url" })],
    ["negative DELIVERY_FEE_POISHA", validSource({ DELIVERY_FEE_POISHA: "-1" })],
    ["invalid NODE_ENV", validSource({ NODE_ENV: "staging" })],
    ["zero AI_DAILY_MESSAGE_LIMIT", validSource({ AI_DAILY_MESSAGE_LIMIT: "0" })],
    ["non-integer AI_RATE_LIMIT_MAX", validSource({ AI_RATE_LIMIT_MAX: "2.5" })],
  ])("rejects %s", (_label, source) => {
    expectInvalid(source);
  });

  it("parses optional integration values and treats blank strings as unset", () => {
    const parsed = parseEnv(
      validSource({
        GOOGLE_CLIENT_ID: "  google-client-id  ",
        GOOGLE_CLIENT_SECRET: "google-client-secret",
        CLOUDINARY_CLOUD_NAME: "demo-cloud",
        CLOUDINARY_API_KEY: "123456",
        CLOUDINARY_API_SECRET: "   ",
        COOKIE_SECURE: "false",
        BCRYPT_ROUNDS: "10",
        NODE_ENV: "production",
        GEMINI_API_KEY: "  test-gemini-key  ",
        GEMINI_MODEL: "gemini-2.5-flash-lite",
        AI_DAILY_MESSAGE_LIMIT: "12",
        AI_RATE_LIMIT_MAX: "5",
        STRIPE_SECRET_KEY: "  sk_test_example  ",
        STRIPE_WEBHOOK_SECRET: "  whsec_example  ",
      }),
    );

    expect(parsed.GOOGLE_CLIENT_ID).toBe("google-client-id");
    expect(parsed.GEMINI_API_KEY).toBe("test-gemini-key");
    expect(parsed.GEMINI_MODEL).toBe("gemini-2.5-flash-lite");
    expect(parsed.AI_DAILY_MESSAGE_LIMIT).toBe(12);
    expect(parsed.STRIPE_SECRET_KEY).toBe("sk_test_example");
    expect(parsed.STRIPE_WEBHOOK_SECRET).toBe("whsec_example");
    expect(parsed.AI_RATE_LIMIT_MAX).toBe(5);
    expect(parsed.GOOGLE_CLIENT_SECRET).toBe("google-client-secret");
    expect(parsed.CLOUDINARY_CLOUD_NAME).toBe("demo-cloud");
    expect(parsed.CLOUDINARY_API_KEY).toBe("123456");
    expect(parsed.CLOUDINARY_API_SECRET).toBeUndefined();
    expect(parsed.COOKIE_SECURE).toBe(false);
    expect(parsed.BCRYPT_ROUNDS).toBe(10);
    expect(parsed.NODE_ENV).toBe("production");
  });

  it("parses COOKIE_SECURE=true", () => {
    expect(parseEnv(validSource({ COOKIE_SECURE: "true" })).COOKIE_SECURE).toBe(true);
  });

  it("loads the test environment with Secure cookies disabled over plain HTTP", () => {
    expect(env.NODE_ENV).toBe("test");
    expect(cookieSecure).toBe(false);
    expect(allowedOrigins).toEqual(["http://localhost:3000", "http://localhost:4000"]);
  });
});
