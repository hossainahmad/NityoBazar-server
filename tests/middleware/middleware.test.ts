import { Writable } from "node:stream";

import express, { type Request } from "express";
import mongoose from "mongoose";
import multer from "multer";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createApp } from "../../src/app.js";
import { createLogger } from "../../src/config/logger.js";
import { AppError } from "../../src/lib/app-error.js";
import { createErrorHandler, normalizeError } from "../../src/middleware/error-handler.js";
import { createRateLimiters } from "../../src/middleware/rate-limit.js";
import { getValidated, validate } from "../../src/middleware/validate.js";
import { SessionModel } from "../../src/modules/auth/session.model.js";
import { UserModel } from "../../src/modules/users/user.model.js";
import { DEFAULT_PASSWORD, createUserDirect, loginRequest } from "../helpers/auth.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

const silentLogger = createLogger({ level: "silent" });

function captureLogger(level = "error") {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  return {
    log: createLogger({ level, destination }),
    entries: () =>
      lines
        .join("")
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    lines,
  };
}

describe("middleware and error handling", () => {
  beforeAll(async () => {
    await connectTestDatabase("middleware");
  });

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  describe("rate limiting", () => {
    it("builds default limiters from env and honours disabled overrides", () => {
      const defaults = createRateLimiters();
      expect(defaults.global).toBeTypeOf("function");
      expect(defaults.auth).toBeTypeOf("function");
      expect(defaults.upload).toBeTypeOf("function");
      expect(defaults.ai).toBeTypeOf("function");

      const disabled = createRateLimiters({ global: false, auth: false, upload: false, ai: false });
      expect(disabled).toEqual({ global: null, auth: null, upload: null, ai: null });
    });

    it("applies the global limiter to /api but skips health probes", async () => {
      const limited = createApp({
        logger: silentLogger,
        rateLimits: { global: { windowMs: 60_000, limit: 2 }, auth: false, upload: false },
      });

      // Health checks never consume the global quota, with or without a query string.
      for (const path of ["/api/health", "/api/health", "/api/health?probe=1", "/api/health/"]) {
        const health = await request(limited).get(path).expect(200);
        expect(health.headers["ratelimit-policy"]).toBeUndefined();
      }

      const first = await request(limited).get("/api/does-not-exist").expect(404);
      const second = await request(limited).get("/api/does-not-exist").expect(404);
      for (const response of [first, second]) {
        expect(response.headers["ratelimit-policy"]).toBeDefined();
        expect(response.headers["x-ratelimit-limit"]).toBeUndefined();
      }

      const throttled = await request(limited).get("/api/does-not-exist").expect(429);
      expect(throttled.body).toEqual({
        success: false,
        error: { code: "RATE_LIMITED", message: "Too many requests. Please try again later." },
      });
      expect(throttled.headers["ratelimit-policy"]).toBeDefined();
      expect(throttled.headers["x-ratelimit-limit"]).toBeUndefined();

      // Health remains reachable even after the global quota is exhausted.
      await request(limited).get("/api/health").expect(200);
    });

    it("applies the stricter limiter to auth routes only", async () => {
      const limited = createApp({
        logger: silentLogger,
        rateLimits: { global: false, auth: { windowMs: 60_000, limit: 2 }, upload: false },
      });

      await request(limited).get("/api/auth/me").expect(401);
      await request(limited).get("/api/auth/me").expect(401);
      const throttled = await request(limited).get("/api/auth/me").expect(429);
      expect(throttled.body.error.code).toBe("RATE_LIMITED");
      expect(throttled.headers["ratelimit-policy"]).toBeDefined();

      // Other API routes are not affected by the auth quota.
      await request(limited).get("/api/health").expect(200);
      const login = await request(limited).post("/api/auth/login").send({}).expect(429);
      expect(login.body.error.code).toBe("RATE_LIMITED");

      // A separate app instance has its own limiter store (no global state leak).
      const unlimited = createApp({
        logger: silentLogger,
        rateLimits: { global: false, auth: false, upload: false },
      });
      await request(unlimited).get("/api/auth/me").expect(401);
    });

    it("can disable every limiter for deployments or tests", async () => {
      const unlimited = createApp({
        logger: silentLogger,
        rateLimits: { global: false, auth: false, upload: false },
      });

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await request(unlimited).get("/api/auth/me").expect(401);
        await request(unlimited).get("/api/unknown").expect(404);
      }
    });
  });

  describe("origin verification and CORS", () => {
    const app = createApp({ logger: silentLogger });

    it("allows unsafe requests from the configured client and API origins", async () => {
      for (const origin of ["http://localhost:3000", "http://localhost:4000"]) {
        const response = await request(app)
          .post("/api/auth/login")
          .set("Origin", origin)
          .send({})
          .expect(422);
        expect(response.body.error.code).toBe("VALIDATION_ERROR");
        expect(response.headers["access-control-allow-origin"]).toBe(origin);
        expect(response.headers["access-control-allow-credentials"]).toBe("true");
      }
    });

    it("allows unsafe requests with no Origin/Referer (non-browser clients)", async () => {
      const response = await request(app).post("/api/auth/login").send({}).expect(422);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    });

    it("blocks unsafe requests from unknown origins with 403 ORIGIN_NOT_ALLOWED", async () => {
      const evilOrigin = await request(app)
        .post("/api/auth/login")
        .set("Origin", "https://evil.example")
        .send({ email: "victim@example.com", password: DEFAULT_PASSWORD })
        .expect(403);
      expect(evilOrigin.body).toEqual({
        success: false,
        error: { code: "ORIGIN_NOT_ALLOWED", message: "This request origin is not allowed." },
      });
      expect(evilOrigin.headers["access-control-allow-origin"]).toBeUndefined();

      // A near-miss origin (suffix trick) is rejected as well.
      await request(app)
        .post("/api/auth/login")
        .set("Origin", "http://localhost:3000.evil.example")
        .send({})
        .expect(403);
      await request(app).post("/api/auth/login").set("Origin", "http://localhost:3001").send({}).expect(403);
      await request(app).post("/api/auth/login").set("Origin", "null").send({}).expect(403);
    });

    it("blocks a cross-site login attempt before any session is created", async () => {
      const user = await createUserDirect({ email: "victim@example.com" });

      const csrfAttempt = await request(app)
        .post("/api/auth/login")
        .set("Origin", "https://evil.example")
        .send({ email: user.email, password: DEFAULT_PASSWORD })
        .expect(403);

      expect(csrfAttempt.body.error.code).toBe("ORIGIN_NOT_ALLOWED");
      expect(await SessionModel.countDocuments()).toBe(0);

      // Same credentials from the real client origin succeed.
      const legit = await loginRequest(app, user.email).set("Origin", "http://localhost:3000").expect(200);
      expect(legit.body.success).toBe(true);
      expect(await SessionModel.countDocuments()).toBe(1);
    });

    it("uses the Referer origin when the Origin header is absent", async () => {
      const blocked = await request(app)
        .post("/api/auth/login")
        .set("Referer", "https://evil.example/steal")
        .send({})
        .expect(403);
      expect(blocked.body.error.code).toBe("ORIGIN_NOT_ALLOWED");

      const malformed = await request(app)
        .post("/api/auth/login")
        .set("Referer", "not a url")
        .send({})
        .expect(403);
      expect(malformed.body.error.code).toBe("ORIGIN_NOT_ALLOWED");

      const allowed = await request(app)
        .post("/api/auth/login")
        .set("Referer", "http://localhost:3000/login?next=%2Fshop")
        .send({})
        .expect(422);
      expect(allowed.body.error.code).toBe("VALIDATION_ERROR");
    });

    it("lets the Origin header take precedence over Referer when both are present", async () => {
      // evil Origin + allowed Referer → blocked.
      await request(app)
        .post("/api/auth/login")
        .set("Origin", "https://evil.example")
        .set("Referer", "http://localhost:3000/login")
        .send({})
        .expect(403);

      // allowed Origin + evil Referer → allowed (Referer is ignored).
      const allowed = await request(app)
        .post("/api/auth/login")
        .set("Origin", "http://localhost:3000")
        .set("Referer", "https://evil.example/page")
        .send({})
        .expect(422);
      expect(allowed.body.error.code).toBe("VALIDATION_ERROR");
    });

    it("covers every unsafe method but skips safe methods", async () => {
      const allowed = "http://localhost:3000";

      const patchEvil = await request(app)
        .patch("/api/admin/managers/64b7f0c2a1b2c3d4e5f60718/status")
        .set("Origin", "https://evil.example")
        .send({ status: "active" })
        .expect(403);
      expect(patchEvil.body.error.code).toBe("ORIGIN_NOT_ALLOWED");

      await request(app).patch("/api/unknown").set("Origin", "https://evil.example").send({}).expect(403);
      await request(app).put("/api/unknown").set("Origin", "https://evil.example").send({}).expect(403);
      await request(app).delete("/api/unknown").set("Origin", "https://evil.example").expect(403);

      // With an allowed origin the request reaches routing/auth (404 / 401, not 403).
      const patchAllowed = await request(app)
        .patch("/api/admin/managers/64b7f0c2a1b2c3d4e5f60718/status")
        .set("Origin", allowed)
        .send({ status: "active" })
        .expect(401);
      expect(patchAllowed.body.error.code).toBe("UNAUTHENTICATED");

      const putAllowed = await request(app).put("/api/unknown").set("Origin", allowed).send({}).expect(404);
      expect(putAllowed.body.error.code).toBe("ROUTE_NOT_FOUND");

      // Safe methods are never blocked by the origin check.
      const getWithEvilOrigin = await request(app)
        .get("/api/health")
        .set("Origin", "https://evil.example")
        .expect(200);
      expect(getWithEvilOrigin.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("answers CORS preflight requests for allowed origins", async () => {
      const preflight = await request(app)
        .options("/api/auth/login")
        .set("Origin", "http://localhost:3000")
        .set("Access-Control-Request-Method", "POST")
        .set("Access-Control-Request-Headers", "content-type")
        .expect(204);

      expect(preflight.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
      expect(preflight.headers["access-control-allow-credentials"]).toBe("true");
      expect(preflight.headers["access-control-allow-methods"]).toContain("POST");
    });

    it("does not grant CORS access to unknown origins on safe requests", async () => {
      const response = await request(app)
        .get("/api/health")
        .set("Origin", "https://evil.example")
        .expect(200);

      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
      expect(response.headers["access-control-allow-credentials"]).toBeUndefined();
    });
  });

  describe("validate() middleware", () => {
    const bodySchema = z.object({
      name: z.string().trim().min(2, "Name is too short."),
      user: z.object({ email: z.email("Email is invalid.") }).optional(),
    });
    const querySchema = z.object({
      page: z.coerce.number().int().min(1, "Page must be at least 1.").default(1),
    });
    const paramsSchema = z.object({ kind: z.enum(["alpha", "beta"]) });

    function buildProbeApp() {
      const probe = express();
      probe.use(express.json());
      probe.post(
        "/probe/:kind",
        validate({ body: bodySchema, query: querySchema, params: paramsSchema }),
        (req, res) => {
          res.json({
            body: getValidated(req, "body"),
            query: getValidated(req, "query"),
            params: getValidated(req, "params"),
            rawBody: req.body,
            rawQuery: req.query,
          });
        },
      );
      probe.use(createErrorHandler(silentLogger));
      return probe;
    }

    it("stores coerced values on req.validated without mutating the raw request parts", async () => {
      const probe = buildProbeApp();

      const response = await request(probe)
        .post("/probe/alpha?page=2")
        .send({ name: "  Sam  " })
        .expect(200);

      expect(response.body).toEqual({
        body: { name: "Sam" },
        query: { page: 2 },
        params: { kind: "alpha" },
        rawBody: { name: "  Sam  " },
        rawQuery: { page: "2" },
      });
    });

    it("applies defaults from schemas to missing values", async () => {
      const probe = buildProbeApp();

      const response = await request(probe).post("/probe/beta").send({ name: "Valid Name" }).expect(200);

      expect(response.body.query).toEqual({ page: 1 });
      expect(response.body.body).toEqual({ name: "Valid Name" });
    });

    it("accumulates issues from body, query and params with dot-joined paths", async () => {
      const probe = buildProbeApp();

      const response = await request(probe)
        .post("/probe/gamma?page=0")
        .send({ name: "A", user: { email: "not-an-email" } })
        .expect(422);

      expect(response.body.success).toBe(false);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      expect(response.body.error.message).toBe("The request contains invalid data.");

      const issues = response.body.error.details.issues as { path: string; message: string; code: string }[];
      const byPath = new Map(issues.map((issue) => [issue.path, issue]));
      expect([...byPath.keys()].sort()).toEqual(["kind", "name", "page", "user.email"]);
      expect(byPath.get("name")?.message).toBe("Name is too short.");
      expect(byPath.get("user.email")?.message).toBe("Email is invalid.");
      expect(byPath.get("page")?.message).toBe("Page must be at least 1.");
      for (const issue of issues) {
        expect(issue.code).toEqual(expect.any(String));
        expect(issue.message.length).toBeGreaterThan(0);
      }
    });

    it("rejects a missing body with a 422 structured error", async () => {
      const probe = buildProbeApp();

      const response = await request(probe).post("/probe/alpha").expect(422);

      expect(response.body.error.code).toBe("VALIDATION_ERROR");
      const issues = response.body.error.details.issues as { path: string }[];
      expect(issues.every((issue) => typeof issue.path === "string")).toBe(true);
    });

    it("throws when getValidated() is used for a source that was not validated", () => {
      expect(() => getValidated({} as Request, "params")).toThrow(
        "Request params has not been validated by a validate() middleware.",
      );
    });
  });

  describe("normalizeError()", () => {
    it("passes AppErrors through unchanged", () => {
      const original = new AppError(418, "TEAPOT", "Short and stout.", { extra: true });
      expect(normalizeError(original)).toBe(original);
    });

    it("maps Zod errors to 422 VALIDATION_ERROR with issues", () => {
      const result = z.object({ email: z.email("Bad email.") }).safeParse({ email: "nope" });
      expect(result.success).toBe(false);

      const normalized = normalizeError(result.error);

      expect(normalized).toBeInstanceOf(AppError);
      expect(normalized).toMatchObject({
        statusCode: 422,
        code: "VALIDATION_ERROR",
        message: "The request contains invalid data.",
        details: { issues: [expect.objectContaining({ path: "email", message: "Bad email." })] },
      });
    });

    it("maps body-parser failures to 400 INVALID_JSON and 413 PAYLOAD_TOO_LARGE", () => {
      const parseError = Object.assign(new Error("Unexpected token"), { type: "entity.parse.failed", status: 400 });
      const tooLarge = Object.assign(new Error("request entity too large"), { type: "entity.too.large", status: 413 });

      expect(normalizeError(parseError)).toMatchObject({
        statusCode: 400,
        code: "INVALID_JSON",
        message: "Request body contains invalid JSON.",
      });
      expect(normalizeError(tooLarge)).toMatchObject({
        statusCode: 413,
        code: "PAYLOAD_TOO_LARGE",
        message: "Request body is too large.",
      });
    });

    it("maps multer errors to upload-specific envelopes", () => {
      const tooLarge = new multer.MulterError("LIMIT_FILE_SIZE", "image");
      const unexpected = new multer.MulterError("LIMIT_UNEXPECTED_FILE", "image");

      expect(normalizeError(tooLarge)).toMatchObject({
        statusCode: 413,
        code: "IMAGE_TOO_LARGE",
        message: "Images must be 5 MB or smaller.",
      });
      expect(normalizeError(unexpected)).toMatchObject({
        statusCode: 400,
        code: "INVALID_UPLOAD",
        message: 'The upload could not be processed. Send a single image in the "image" field.',
      });
    });

    it("maps Mongoose validation errors to 422 with field issues", async () => {
      const invalid = new UserModel({ name: "A", email: "not-an-email", role: "wizard" });
      const validationError = await invalid.validate().catch((error: unknown) => error);

      const normalized = normalizeError(validationError);

      expect(normalized).toBeInstanceOf(AppError);
      expect(normalized).toMatchObject({ statusCode: 422, code: "VALIDATION_ERROR" });
      const issues = (normalized.details as { issues: { path: string; message: string; code: string }[] }).issues;
      expect(issues.map((issue) => issue.path).sort()).toEqual(["email", "name", "role"]);
      for (const issue of issues) {
        expect(issue.message.length).toBeGreaterThan(0);
        expect(issue.code.length).toBeGreaterThan(0);
      }
    });

    it("maps Mongoose cast errors to 400 INVALID_IDENTIFIER", () => {
      const castError = new mongoose.Error.CastError("ObjectId", "not-an-id", "_id");

      expect(normalizeError(castError)).toMatchObject({
        statusCode: 400,
        code: "INVALID_IDENTIFIER",
        message: "The provided identifier is not valid.",
      });
    });

    it("maps duplicate key errors to 409 CONFLICT", () => {
      const duplicate = Object.assign(new Error("E11000 duplicate key error"), {
        code: 11000,
        keyValue: { email: "taken@example.com" },
      });

      const normalized = normalizeError(duplicate);

      expect(normalized).toMatchObject({
        statusCode: 409,
        code: "CONFLICT",
        message: "A record with the same unique value already exists.",
      });
      expect(JSON.stringify(normalized)).not.toContain("taken@example.com");
    });

    it("maps other client-status errors to BAD_REQUEST and hides unknown errors behind a 500", () => {
      expect(normalizeError(Object.assign(new Error("slow down"), { status: 429 }))).toMatchObject({
        statusCode: 429,
        code: "BAD_REQUEST",
        message: "The request could not be processed.",
      });
      expect(normalizeError(Object.assign(new Error("legacy"), { statusCode: 404 }))).toMatchObject({
        statusCode: 404,
        code: "BAD_REQUEST",
      });

      for (const thrown of [
        new Error("connection string mongodb://user:secret@host/db"),
        "a raw string",
        null,
        undefined,
        { code: "NOT_A_MONGO_CODE", status: 200 },
      ]) {
        const normalized = normalizeError(thrown);
        expect(normalized).toMatchObject({
          statusCode: 500,
          code: "INTERNAL_SERVER_ERROR",
          message: "Something went wrong on our side. Please try again.",
        });
        expect(normalized.details).toBeUndefined();
        expect(JSON.stringify(normalized)).not.toContain("secret");
      }
    });
  });

  describe("createErrorHandler()", () => {
    function buildErrorProbeApp(log: ReturnType<typeof createLogger>) {
      const probe = express();
      probe.use((req, _res, next) => {
        (req as Request & { id?: string }).id = req.get("x-request-id") ?? "req-probe-1";
        next();
      });

      probe.get("/boom", () => {
        throw new Error("database password leaked in message");
      });
      probe.get("/async-boom", async () => {
        await Promise.resolve();
        throw new Error("async failure with secret-token-123");
      });
      probe.get("/operational", () => {
        throw new AppError(409, "EMAIL_IN_USE", "That email is already registered.", { field: "email" });
      });

      probe.use(createErrorHandler(log));
      return probe;
    }

    it("replaces unexpected error details with a generic 500 and logs the real error server-side", async () => {
      const capture = captureLogger("error");
      const probe = buildErrorProbeApp(capture.log);

      const response = await request(probe).get("/boom").set("x-request-id", "req-abc-999").expect(500);

      expect(response.body).toEqual({
        success: false,
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "Something went wrong on our side. Please try again.",
        },
      });
      expect(JSON.stringify(response.body)).not.toContain("password");
      expect(JSON.stringify(response.body)).not.toContain("leaked");

      const entries = capture.entries();
      const logged = entries.find((entry) => entry.msg === "Unhandled request error");
      expect(logged).toBeDefined();
      expect(logged).toMatchObject({
        requestId: "req-abc-999",
        method: "GET",
        url: "/boom",
        service: "nityobazar-api",
      });
      const err = logged?.err as { message?: string; stack?: string } | undefined;
      expect(err?.message).toBe("database password leaked in message");
      expect(typeof err?.stack).toBe("string");
    });

    it("handles rejected promises from async route handlers the same way", async () => {
      const capture = captureLogger("error");
      const probe = buildErrorProbeApp(capture.log);

      const response = await request(probe).get("/async-boom").expect(500);

      expect(response.body.error.code).toBe("INTERNAL_SERVER_ERROR");
      expect(JSON.stringify(response.body)).not.toContain("secret-token-123");
      expect(capture.lines.join("")).toContain("async failure with secret-token-123");
      const logged = capture.entries().find((entry) => entry.msg === "Unhandled request error");
      expect(logged?.requestId).toBe("req-probe-1");
    });

    it("sends operational AppErrors with their code, details and status without error logging", async () => {
      const capture = captureLogger("error");
      const probe = buildErrorProbeApp(capture.log);

      const response = await request(probe).get("/operational").expect(409);

      expect(response.body).toEqual({
        success: false,
        error: { code: "EMAIL_IN_USE", message: "That email is already registered.", details: { field: "email" } },
      });
      expect(capture.lines).toHaveLength(0);
    });

    it("does not cache partial responses when headers were already sent", async () => {
      const capture = captureLogger("error");
      const probe = express();
      probe.get("/partial", (_req, res) => {
        res.status(200).json({ partial: true });
        throw new Error("failed after headers were sent");
      });
      probe.use(createErrorHandler(capture.log));

      const response = await request(probe).get("/partial");

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ partial: true });
      // The error is still logged for investigation.
      expect(capture.lines.join("")).toContain("failed after headers were sent");
    });
  });
});
