import { Schema, model } from "mongoose";
import type { Types } from "mongoose";

/**
 * Single-use, hashed password reset tokens (routes are added in Phase 5 with
 * the SMTP email delivery flow).
 */
export interface PasswordResetToken {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
  usedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const passwordResetTokenSchema = new Schema<PasswordResetToken>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

passwordResetTokenSchema.index({ tokenHash: 1 }, { unique: true, name: "tokenHash_unique" });
passwordResetTokenSchema.index({ user: 1 }, { name: "user" });
passwordResetTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "expiresAt_ttl" });

export const PasswordResetTokenModel = model<PasswordResetToken>(
  "PasswordResetToken",
  passwordResetTokenSchema,
);
