import { Writable } from "node:stream";

import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../src/app.js";
import { createLogger } from "../../src/config/logger.js";
import { AppError } from "../../src/lib/app-error.js";
import { createSmtpEmailSender } from "../../src/lib/email-sender.js";
import { GENERIC_PASSWORD_RESET_MESSAGE } from "../../src/modules/auth/auth.service.js";
import { PasswordResetTokenModel } from "../../src/modules/auth/password-reset-token.model.js";
import { createUserDirect } from "../helpers/auth.js";
import { FakeEmailSender } from "../helpers/customer.js";
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from "../helpers/database.js";

describe("email sender seam", () => {
  it("reports not configured when SMTP credentials are missing and refuses to send", async () => {
    const sender = createSmtpEmailSender({
      host: undefined,
      port: 587,
      user: undefined,
      pass: undefined,
      from: "NityoBazar <no-reply@nityobazar.test>",
    });

    expect(sender.configured).toBe(false);
    const error = await sender
      .sendPasswordReset({
        to: "user@example.com",
        name: "User",
        resetUrl: "http://localhost:3000/reset-password?token=abc",
        expiresInMinutes: 30,
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(503);
    expect((error as AppError).code).toBe("EMAIL_NOT_CONFIGURED");
  });
});

describe("non-production password reset without SMTP", () => {
  const chunks: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
  const logger = createLogger({ level: "info", destination });
  const emailSender = new FakeEmailSender(false);
  const app = createApp({ emailSender, logger });

  beforeAll(async () => {
    await connectTestDatabase("password_reset_dev_log");
  });

  beforeEach(async () => {
    chunks.length = 0;
    await clearTestDatabase();
  });

  afterAll(async () => {
    await disconnectTestDatabase();
  });

  it("logs the reset link instead of failing, without sending an email", async () => {
    await createUserDirect({ email: "devreset@example.com", name: "Dev Reset" });

    const response = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "devreset@example.com" })
      .expect(200);

    expect(response.body).toEqual({
      success: true,
      data: { message: GENERIC_PASSWORD_RESET_MESSAGE },
    });
    expect(emailSender.sent).toHaveLength(0);
    expect(await PasswordResetTokenModel.countDocuments()).toBe(1);
    expect(chunks.join("")).toContain("/reset-password?token=");
  });

  it("returns the generic message without logging for an unknown email", async () => {
    const response = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "missing@example.com" })
      .expect(200);

    expect(response.body.data.message).toBe(GENERIC_PASSWORD_RESET_MESSAGE);
    expect(chunks.join("")).not.toContain("/reset-password?token=");
  });
});
