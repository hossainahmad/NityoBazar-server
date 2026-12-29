import { randomBytes } from "node:crypto";

import mongoose, { Types } from "mongoose";
import type { HydratedDocument } from "mongoose";
import type { Logger } from "pino";

import { env, isProduction } from "../../config/env.js";
import { AppError } from "../../lib/app-error.js";
import type { EmailSender } from "../../lib/email-sender.js";
import { getDummyPasswordHash, hashPassword, verifyPassword } from "../../lib/password.js";
import {
  hashToken,
  refreshTokenExpiresAt,
  safeEqualHex,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from "../../lib/tokens.js";
import { UserModel, type User } from "../users/user.model.js";
import { toPublicUser, type PublicUser } from "../users/user.presenter.js";
import { PasswordResetTokenModel } from "./password-reset-token.model.js";
import type {
  ForgotPasswordInput,
  LoginInput,
  RegisterInput,
  ResetPasswordInput,
} from "./auth.validation.js";
import type { GoogleProfile } from "./google-oauth.js";
import { SessionModel } from "./session.model.js";

export interface SessionMeta {
  userAgent?: string | null;
  ip?: string | null;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface AuthResult {
  user: PublicUser;
  tokens: TokenPair;
}

export interface RegistrationResult {
  user: PublicUser;
  requiresApproval: boolean;
  /** Null for manager registrations (pending admin approval, no session). */
  tokens: TokenPair | null;
}

export type GoogleAuthErrorCode =
  | "google_email_unverified"
  | "google_account_conflict"
  | "account_pending_approval"
  | "account_inactive";

/** Error carrying the redirect error code for failed Google sign-ins. */
export class GoogleAuthError extends Error {
  readonly code: GoogleAuthErrorCode;

  constructor(code: GoogleAuthErrorCode, message: string) {
    super(message);
    this.name = "GoogleAuthError";
    this.code = code;
  }
}

type SessionUser = Pick<User, "_id" | "role" | "tokenVersion">;

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;
const DUPLICATE_KEY_CODE = 11000;

function isDuplicateKeyError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (error as { code?: unknown }).code === DUPLICATE_KEY_CODE;
}

function isObjectIdString(value: string): boolean {
  return OBJECT_ID_PATTERN.test(value);
}

function truncate(value: string | null | undefined, maxLength: number): string | null {
  if (!value) return null;
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function sanitizeMeta(meta: SessionMeta): { userAgent: string | null; ip: string | null } {
  return {
    userAgent: truncate(meta.userAgent, 300),
    ip: truncate(meta.ip, 64),
  };
}

/**
 * Creates a Session document holding only the refresh token's SHA-256 hash,
 * then signs a matching access token for the same session id.
 */
async function createSession(
  user: SessionUser,
  meta: SessionMeta,
  sessionId: Types.ObjectId = new Types.ObjectId(),
): Promise<{ sessionId: Types.ObjectId; tokens: TokenPair }> {
  const userId = user._id.toString();
  const sid = sessionId.toString();
  const refreshToken = signRefreshToken({ userId, tokenVersion: user.tokenVersion, sessionId: sid });
  const { userAgent, ip } = sanitizeMeta(meta);

  await SessionModel.create({
    _id: sessionId,
    user: user._id,
    refreshTokenHash: hashToken(refreshToken),
    userAgent,
    ip,
    expiresAt: refreshTokenExpiresAt(),
  });

  const accessToken = signAccessToken({
    userId,
    role: user.role,
    tokenVersion: user.tokenVersion,
    sessionId: sid,
  });

  return { sessionId, tokens: { accessToken, refreshToken } };
}

/** Revokes every active session belonging to a user. */
export async function revokeAllSessions(userId: string | Types.ObjectId): Promise<void> {
  await SessionModel.updateMany(
    { user: userId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
}

export async function registerUser(input: RegisterInput, meta: SessionMeta): Promise<RegistrationResult> {
  const existing = await UserModel.exists({ email: input.email });
  if (existing) {
    throw new AppError(409, "EMAIL_IN_USE", "An account with this email already exists.");
  }

  const isManager = input.role === "manager";
  const passwordHash = await hashPassword(input.password);

  let user: HydratedDocument<User>;
  try {
    user = await UserModel.create({
      name: input.name,
      email: input.email,
      passwordHash,
      photoUrl: input.photoUrl ?? null,
      role: isManager ? "manager" : "customer",
      status: isManager ? "pending" : "active",
      provider: "local",
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new AppError(409, "EMAIL_IN_USE", "An account with this email already exists.");
    }
    throw error;
  }

  if (isManager) {
    return { user: toPublicUser(user), requiresApproval: true, tokens: null };
  }

  const { tokens } = await createSession(user, meta);
  return { user: toPublicUser(user), requiresApproval: false, tokens };
}

function assertCanAuthenticate(user: Pick<User, "status">): void {
  if (user.status === "pending") {
    throw new AppError(403, "ACCOUNT_PENDING_APPROVAL", "Your account is awaiting administrator approval.");
  }
  if (user.status !== "active") {
    throw new AppError(403, "ACCOUNT_INACTIVE", "Your account has been deactivated. Please contact support.");
  }
}

export async function loginUser(input: LoginInput, meta: SessionMeta): Promise<AuthResult> {
  const user = await UserModel.findOne({ email: input.email }).select("+passwordHash");

  // Compare against a real bcrypt hash even for unknown emails so timing does
  // not reveal whether the account exists.
  const fallbackHash = user?.passwordHash ? null : await getDummyPasswordHash();
  const passwordOk = await verifyPassword(input.password, user?.passwordHash ?? fallbackHash ?? "");

  if (!user || !user.passwordHash || !passwordOk) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
  }

  assertCanAuthenticate(user);

  const { tokens } = await createSession(user, meta);
  return { user: toPublicUser(user), tokens };
}

/**
 * Rotates a refresh token: the presented session is atomically revoked and a
 * new session/token pair is issued. A revoked, expired, mismatched or reused
 * refresh token revokes every active session of that user.
 */
export async function refreshAuthSession(rawToken: string | undefined, meta: SessionMeta): Promise<AuthResult> {
  const invalid = () =>
    new AppError(401, "INVALID_REFRESH_TOKEN", "Your session has expired. Please sign in again.");

  if (!rawToken) throw invalid();

  const claims = verifyRefreshToken(rawToken);
  if (!claims || !isObjectIdString(claims.sid) || !isObjectIdString(claims.sub)) {
    throw invalid();
  }

  const session = await SessionModel.findById(claims.sid);
  if (!session || session.user.toString() !== claims.sub) {
    await revokeAllSessions(claims.sub);
    throw invalid();
  }

  const presentedHash = hashToken(rawToken);
  if (session.revokedAt || !safeEqualHex(session.refreshTokenHash, presentedHash)) {
    // Reuse of a rotated/revoked (or tampered) token: revoke the whole family.
    await revokeAllSessions(claims.sub);
    throw invalid();
  }

  if (session.expiresAt.getTime() <= Date.now()) {
    throw invalid();
  }

  const user = await UserModel.findById(claims.sub);
  if (!user || user.status !== "active" || user.tokenVersion !== claims.tv) {
    await revokeAllSessions(claims.sub);
    throw invalid();
  }

  const newSessionId = new Types.ObjectId();
  // Conditional update: only one concurrent refresh can win this rotation.
  const rotated = await SessionModel.findOneAndUpdate(
    { _id: session._id, revokedAt: null, refreshTokenHash: presentedHash },
    { $set: { revokedAt: new Date(), replacedBy: newSessionId } },
    { returnDocument: "before" },
  );

  if (!rotated) {
    await revokeAllSessions(claims.sub);
    throw invalid();
  }

  const { tokens } = await createSession(user, meta, newSessionId);
  return { user: toPublicUser(user), tokens };
}

/** Revokes the session matching the presented refresh token. Idempotent. */
export async function logoutSession(rawToken: string | undefined): Promise<void> {
  if (!rawToken) return;

  const claims = verifyRefreshToken(rawToken);
  if (!claims || !isObjectIdString(claims.sid)) return;

  await SessionModel.updateOne(
    { _id: claims.sid, refreshTokenHash: hashToken(rawToken), revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
}

/** Logs the user out everywhere: bumps tokenVersion and revokes all sessions. */
export async function logoutAllSessions(userId: string): Promise<void> {
  await UserModel.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
  await revokeAllSessions(userId);
}

export const PASSWORD_RESET_TTL_MINUTES = 30;
export const GENERIC_PASSWORD_RESET_MESSAGE =
  "If an account exists for that email, we have sent password reset instructions.";

export interface PasswordResetDeps {
  emailSender: EmailSender;
  logger?: Logger;
}

const INVALID_RESET_TOKEN_MESSAGE = "This password reset link is invalid or has expired.";

/**
 * Creates a single-use, hashed reset token for an active local account and
 * delivers the link through the configured email sender. The response is
 * always generic so callers cannot enumerate registered emails. Production
 * refuses to pretend an email was sent when SMTP is not configured.
 */
export async function requestPasswordReset(
  input: ForgotPasswordInput,
  deps: PasswordResetDeps,
): Promise<{ message: string }> {
  const { emailSender, logger } = deps;

  if (isProduction && !emailSender.configured) {
    throw new AppError(
      503,
      "EMAIL_NOT_CONFIGURED",
      "Password reset email delivery is not configured on this server.",
    );
  }

  const user = await UserModel.findOne({
    email: input.email,
    status: "active",
    provider: "local",
  }).select("+passwordHash");

  if (!user || !user.passwordHash) {
    return { message: GENERIC_PASSWORD_RESET_MESSAGE };
  }

  const now = new Date();
  const rawToken = randomBytes(32).toString("hex");
  const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000);

  // Only the newest link remains usable.
  await PasswordResetTokenModel.updateMany(
    { user: user._id, usedAt: null },
    { $set: { usedAt: now } },
  );
  await PasswordResetTokenModel.create({
    user: user._id,
    tokenHash: hashToken(rawToken),
    expiresAt,
  });

  const resetUrl = new URL("/reset-password", env.CLIENT_ORIGIN);
  resetUrl.searchParams.set("token", rawToken);

  if (emailSender.configured) {
    await emailSender.sendPasswordReset({
      to: user.email,
      name: user.name,
      resetUrl: resetUrl.toString(),
      expiresInMinutes: PASSWORD_RESET_TTL_MINUTES,
    });
  } else {
    // Non-production only: production was rejected above.
    logger?.info(
      { email: user.email, resetUrl: resetUrl.toString() },
      "Password reset link generated (email delivery is not configured)",
    );
  }

  return { message: GENERIC_PASSWORD_RESET_MESSAGE };
}

/**
 * Consumes a reset token atomically, stores the new password hash, bumps
 * tokenVersion and revokes every existing session so old cookies stop working.
 */
export async function resetPasswordWithToken(input: ResetPasswordInput): Promise<void> {
  const passwordHash = await hashPassword(input.newPassword);
  const now = new Date();
  const tokenHash = hashToken(input.token);

  const token = await PasswordResetTokenModel.findOneAndUpdate(
    { tokenHash, usedAt: null, expiresAt: mongoose.trusted({ $gt: now }) },
    { $set: { usedAt: now } },
    { returnDocument: "after" },
  );

  if (!token) {
    throw new AppError(400, "INVALID_RESET_TOKEN", INVALID_RESET_TOKEN_MESSAGE);
  }

  const updated = await UserModel.findOneAndUpdate(
    { _id: token.user, status: "active", provider: "local" },
    { $set: { passwordHash }, $inc: { tokenVersion: 1 } },
    { returnDocument: "after" },
  );

  if (!updated) {
    throw new AppError(400, "INVALID_RESET_TOKEN", INVALID_RESET_TOKEN_MESSAGE);
  }

  await PasswordResetTokenModel.updateMany(
    { user: updated._id, usedAt: null },
    { $set: { usedAt: now } },
  );
  await revokeAllSessions(updated._id);
}

async function findOrCreateGoogleUser(
  profile: GoogleProfile,
  email: string,
  allowRetry = true,
): Promise<HydratedDocument<User>> {
  const byGoogleId = await UserModel.findOne({ googleId: profile.googleId });
  if (byGoogleId) return byGoogleId;

  const byEmail = await UserModel.findOne({ email });
  if (byEmail) {
    if (byEmail.googleId && byEmail.googleId !== profile.googleId) {
      throw new GoogleAuthError(
        "google_account_conflict",
        "This email is already linked to a different Google account.",
      );
    }

    if (!byEmail.googleId || (!byEmail.photoUrl && profile.picture)) {
      if (!byEmail.googleId) byEmail.googleId = profile.googleId;
      if (!byEmail.photoUrl && profile.picture) byEmail.photoUrl = truncate(profile.picture, 500);
      await byEmail.save();
    }

    return byEmail;
  }

  const localPart = email.split("@")[0] ?? "";
  const displayName = (profile.name ?? "").trim();
  const name = (displayName.length >= 2 ? displayName : localPart.length >= 2 ? localPart : "NityoBazar User").slice(0, 80);

  try {
    return await UserModel.create({
      name,
      email,
      passwordHash: null,
      photoUrl: truncate(profile.picture, 500),
      role: "customer",
      status: "active",
      provider: "google",
      googleId: profile.googleId,
    });
  } catch (error) {
    if (isDuplicateKeyError(error) && allowRetry) {
      return findOrCreateGoogleUser(profile, email, false);
    }
    throw error;
  }
}

/**
 * Signs in (or provisions) the account for a verified Google profile. Existing
 * accounts are linked by verified email; brand-new OAuth users are always
 * customers. Managers awaiting approval or deactivated accounts are rejected.
 */
export async function loginWithGoogle(profile: GoogleProfile, meta: SessionMeta): Promise<AuthResult> {
  const email = profile.email.trim().toLowerCase();
  if (!email || !profile.emailVerified) {
    throw new GoogleAuthError("google_email_unverified", "Your Google email address is not verified.");
  }

  const user = await findOrCreateGoogleUser(profile, email);

  if (user.status === "pending") {
    throw new GoogleAuthError("account_pending_approval", "Your account is awaiting administrator approval.");
  }
  if (user.status !== "active") {
    throw new GoogleAuthError("account_inactive", "Your account has been deactivated. Please contact support.");
  }

  const { tokens } = await createSession(user, meta);
  return { user: toPublicUser(user), tokens };
}
