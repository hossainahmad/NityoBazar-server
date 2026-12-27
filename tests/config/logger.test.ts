import { Writable } from "node:stream";

import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createLogger, createRequestLogger } from "../../src/config/logger.js";

function captureLogger(level = "info") {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  const log = createLogger({ level, destination });
  return { log, lines };
}

describe("Pino logger", () => {
  it("redacts passwords, hashes, tokens, cookies and authorization headers", () => {
    const { log, lines } = captureLogger();
    const output = () => lines.join("");

    log.info(
      {
        password: "plain-password-value",
        user: { passwordHash: "hash-value-secret", refreshToken: "refresh-value-secret" },
        headers: { authorization: "Bearer header-secret", cookie: "session=cookie-secret" },
        req: { headers: { authorization: "Bearer nested-secret", cookie: "nested=cookie-secret" } },
        safe: "visible-value",
      },
      "sensitive payload check",
    );

    const text = output();
    expect(text).toContain("[REDACTED]");
    expect(text).toContain("visible-value");
    expect(text).not.toContain("plain-password-value");
    expect(text).not.toContain("hash-value-secret");
    expect(text).not.toContain("refresh-value-secret");
    expect(text).not.toContain("header-secret");
    expect(text).not.toContain("cookie-secret");
    expect(text).not.toContain("nested-secret");
  });

  it("tags entries with the service name and ISO timestamp", () => {
    const { log, lines } = captureLogger();

    log.info({ feature: "test" }, "service tag check");

    const entry = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(entry).toMatchObject({ service: "nityobazar-api", env: "test", msg: "service tag check" });
    expect(new Date(String(entry.time)).toISOString()).toBe(entry.time);
  });
});

describe("HTTP request logging", () => {
  function buildProbeApp(log: ReturnType<typeof createLogger>) {
    const app = express();
    app.use(createRequestLogger(log));
    app.use(express.json());
    app.get("/api/health", (_req, res) => {
      res.json({ ok: true });
    });
    app.post("/api/echo", (req, res) => {
      const body = req.body as Record<string, unknown>;
      res.status(201).json({ ok: true, received: Object.keys(body).length });
    });
    return app;
  }

  it("logs method, url, status and request id without headers, cookies or body", async () => {
    const { log, lines } = captureLogger();
    const app = buildProbeApp(log);

    const response = await request(app)
      .post("/api/echo")
      .set("x-request-id", "req-abc-123")
      .set("Authorization", "Bearer super-secret-token")
      .set("Cookie", "nb_access_token=secret-cookie-value")
      .send({ password: "body-password-secret" })
      .expect(201);

    expect(response.headers["x-request-id"]).toBe("req-abc-123");

    const text = lines.join("");
    const entry = JSON.parse(lines[0] ?? "{}") as {
      req?: { id?: string; method?: string; url?: string };
      res?: { statusCode?: number };
      responseTime?: number;
    };
    expect(entry.req).toEqual({ id: "req-abc-123", method: "POST", url: "/api/echo" });
    expect(entry.res).toEqual({ statusCode: 201 });
    expect(typeof entry.responseTime).toBe("number");

    expect(text).not.toContain("super-secret-token");
    expect(text).not.toContain("secret-cookie-value");
    expect(text).not.toContain("body-password-secret");
  });

  it("generates a request id when none is supplied and ignores oversized ids", async () => {
    const { log } = captureLogger();
    const app = buildProbeApp(log);

    const first = await request(app).post("/api/echo").send({ ok: true }).expect(201);
    const firstId = first.headers["x-request-id"];
    expect(firstId).toMatch(/^[0-9a-f-]{36}$/);

    const oversized = "x".repeat(65);
    const second = await request(app)
      .post("/api/echo")
      .set("x-request-id", oversized)
      .send({ ok: true })
      .expect(201);
    expect(second.headers["x-request-id"]).not.toBe(oversized);
    expect(second.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("skips access logs for health probes", async () => {
    const { log, lines } = captureLogger();
    const app = buildProbeApp(log);

    await request(app).get("/api/health").expect(200);
    await request(app).get("/api/health?probe=1").expect(200);

    expect(lines).toHaveLength(0);
  });
});
