import nodemailer from "nodemailer";

import { AppError } from "./app-error.js";

export interface PasswordResetEmailInput {
  to: string;
  name: string;
  resetUrl: string;
  expiresInMinutes: number;
}

/**
 * Email delivery seam. Tests inject a fake sender to capture the reset link;
 * deployments without SMTP credentials get an explicit 503 instead of a fake
 * "email sent" result (except non-production, where the link is logged).
 */
export interface EmailSender {
  readonly configured: boolean;
  sendPasswordReset(input: PasswordResetEmailInput): Promise<void>;
}

export interface SmtpConfig {
  host?: string;
  port: number;
  user?: string;
  pass?: string;
  from: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function createSmtpEmailSender(config: SmtpConfig): EmailSender {
  const host = config.host?.trim();
  const user = config.user?.trim();
  const pass = config.pass?.trim();
  const from = config.from.trim();
  const configured = Boolean(host && user && pass && from);

  const transporter = configured
    ? nodemailer.createTransport({
        host,
        port: config.port,
        secure: config.port === 465,
        auth: { user, pass },
      })
    : null;

  return {
    configured,

    async sendPasswordReset(input: PasswordResetEmailInput): Promise<void> {
      if (!transporter) {
        throw new AppError(503, "EMAIL_NOT_CONFIGURED", "Email delivery is not configured on this server.");
      }

      const name = escapeHtml(input.name);
      const resetUrl = escapeHtml(input.resetUrl);
      const minutes = input.expiresInMinutes;

      try {
        await transporter.sendMail({
          from,
          to: input.to,
          subject: "Reset your NityoBazar password",
          text: [
            `Hi ${input.name},`,
            "",
            "We received a request to reset your NityoBazar password.",
            `Open this link within ${minutes} minutes to choose a new password:`,
            input.resetUrl,
            "",
            "If you did not request this, you can safely ignore this email.",
          ].join("\n"),
          html: `<p>Hi ${name},</p>
<p>We received a request to reset your NityoBazar password.</p>
<p>Open this link within ${minutes} minutes to choose a new password:</p>
<p><a href="${resetUrl}">Reset your password</a></p>
<p>If you did not request this, you can safely ignore this email.</p>`,
        });
      } catch {
        throw new AppError(502, "EMAIL_SEND_FAILED", "We could not send the reset email right now. Please try again later.");
      }
    },
  };
}
