import request from "supertest";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/env.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/config/env.js")>();
  return { ...original, isProduction: true };
});

import { createApp } from "../../src/app.js";
import { FakeEmailSender } from "../helpers/customer.js";

describe("password reset when SMTP is not configured", () => {
  it("fails explicitly in production instead of pretending an email was sent", async () => {
    const emailSender = new FakeEmailSender(false);
    const app = createApp({ emailSender });

    const response = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "anyone@example.com" })
      .expect(503);

    expect(response.body).toEqual({
      success: false,
      error: {
        code: "EMAIL_NOT_CONFIGURED",
        message: "Password reset email delivery is not configured on this server.",
      },
    });
    expect(emailSender.sent).toHaveLength(0);
  });

  it("still validates the request body before reporting the configuration error", async () => {
    const app = createApp({ emailSender: new FakeEmailSender(false) });

    const response = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "not-an-email" })
      .expect(422);

    expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });
});
