import { z } from "zod";

import { AppError } from "../lib/app-error.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { revokeAllSessions } from "../modules/auth/auth.service.js";
import { emailSchema, passwordSchema } from "../modules/auth/auth.validation.js";
import { UserModel } from "../modules/users/user.model.js";
import { toPublicUser, type PublicUser } from "../modules/users/user.presenter.js";

const seedAdminEnvSchema = z.object({
  ADMIN_NAME: z
    .string()
    .trim()
    .min(2, "ADMIN_NAME must be at least 2 characters.")
    .max(80, "ADMIN_NAME must be at most 80 characters.")
    .default("Platform Administrator"),
  ADMIN_EMAIL: emailSchema,
  ADMIN_PASSWORD: passwordSchema,
});

export interface SeedAdminInput {
  name: string;
  email: string;
  password: string;
}

export interface SeedAdminResult {
  created: boolean;
  updated: boolean;
  user: PublicUser;
}

/**
 * Parses the ADMIN_* environment variables separately from the main server
 * env schema so ordinary API processes never require admin credentials.
 */
export function parseSeedAdminEnv(source: NodeJS.ProcessEnv = process.env): SeedAdminInput {
  const result = seedAdminEnvSchema.safeParse({
    ADMIN_NAME: source.ADMIN_NAME,
    ADMIN_EMAIL: source.ADMIN_EMAIL,
    ADMIN_PASSWORD: source.ADMIN_PASSWORD,
  });

  if (!result.success) {
    throw new AppError(400, "INVALID_SEED_ENV", "Invalid admin seed environment.", {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
        code: issue.code,
      })),
    });
  }

  return {
    name: result.data.ADMIN_NAME,
    email: result.data.ADMIN_EMAIL,
    password: result.data.ADMIN_PASSWORD,
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { code?: unknown }).code === 11000;
}

/**
 * Idempotently creates or updates the initial administrator from env-provided
 * credentials. It refuses to take over an existing non-admin account with the
 * same email. Password changes and reactivation bump tokenVersion and revoke
 * existing sessions, exactly like other credential changes.
 */
export async function seedAdmin(input: SeedAdminInput): Promise<SeedAdminResult> {
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();

  const existing = await UserModel.findOne({ email }).select("+passwordHash");

  if (!existing) {
    const passwordHash = await hashPassword(input.password);
    try {
      const created = await UserModel.create({
        name,
        email,
        passwordHash,
        role: "admin",
        status: "active",
        provider: "local",
        tokenVersion: 0,
      });
      return { created: true, updated: false, user: toPublicUser(created) };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError(
          409,
          "ADMIN_EMAIL_CONFLICT",
          "Another account with the admin email was created concurrently. Re-run the seed.",
        );
      }
      throw error;
    }
  }

  if (existing.role !== "admin") {
    throw new AppError(
      409,
      "ADMIN_EMAIL_CONFLICT",
      `Cannot seed an admin with ${email}: the email already belongs to a non-admin account.`,
    );
  }

  const passwordMatches = existing.passwordHash
    ? await verifyPassword(input.password, existing.passwordHash)
    : false;
  const needsPassword = !passwordMatches;
  const needsName = existing.name !== name;
  const needsActivation = existing.status !== "active";

  if (!needsPassword && !needsName && !needsActivation) {
    return { created: false, updated: false, user: toPublicUser(existing) };
  }

  existing.name = name;
  if (needsPassword) existing.passwordHash = await hashPassword(input.password);
  existing.status = "active";
  if (needsPassword || needsActivation) existing.tokenVersion += 1;
  await existing.save();

  if (needsPassword || needsActivation) {
    await revokeAllSessions(existing._id);
  }

  return { created: false, updated: true, user: toPublicUser(existing) };
}
