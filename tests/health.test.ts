import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

const app = createApp();

describe("API foundation", () => {
  it("GET /api/health returns the standard success envelope", async () => {
    const response = await request(app).get("/api/health").expect(200);

    expect(response.body).toMatchObject({
      success: true,
      data: {
        status: "ok",
        service: "nityobazar-api",
      },
    });
    expect(response.body.data.timestamp).toEqual(expect.any(String));
    expect(Number.isNaN(Date.parse(response.body.data.timestamp))).toBe(false);
  });

  it("applies baseline security headers and hides the server fingerprint", async () => {
    const response = await request(app).get("/api/health").expect(200);

    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-security-policy"]).toBeDefined();
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });

  it("allows the configured client origin through CORS", async () => {
    const response = await request(app)
      .get("/api/health")
      .set("Origin", "http://localhost:3000")
      .expect(200);

    expect(response.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("does not grant CORS access to unknown origins", async () => {
    const response = await request(app)
      .get("/api/health")
      .set("Origin", "https://evil.example")
      .expect(200);

    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("returns a consistent 404 envelope for unknown routes", async () => {
    const response = await request(app).get("/api/does-not-exist").expect(404);

    expect(response.body).toEqual({
      success: false,
      error: {
        code: "ROUTE_NOT_FOUND",
        message: "Route GET /api/does-not-exist was not found.",
      },
    });
  });

  it("rejects malformed JSON with a 400 instead of a 500", async () => {
    const response = await request(app)
      .post("/api/health")
      .set("Content-Type", "application/json")
      .send('{"broken":')
      .expect(400);

    expect(response.body).toEqual({
      success: false,
      error: {
        code: "INVALID_JSON",
        message: "Request body contains invalid JSON.",
      },
    });
  });
});
