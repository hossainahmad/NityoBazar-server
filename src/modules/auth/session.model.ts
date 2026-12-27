import { Schema, model } from "mongoose";
import type { Types } from "mongoose";

/**
 * One refresh-token family per login. Only the SHA-256 hash of the refresh JWT
 * is stored, so a database leak cannot be replayed against the API.
 */
export interface Session {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  refreshTokenHash: string;
  userAgent?: string | null;
  ip?: string | null;
  expiresAt: Date;
  revokedAt?: Date | null;
  /** Set when the session was rotated into a newer session (reuse detection). */
  replacedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const sessionSchema = new Schema<Session>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    refreshTokenHash: { type: String, required: true },
    userAgent: { type: String, maxlength: 300, default: null },
    ip: { type: String, maxlength: 64, default: null },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    replacedBy: { type: Schema.Types.ObjectId, ref: "Session", default: null },
  },
  { timestamps: true, versionKey: false },
);

sessionSchema.index({ user: 1, revokedAt: 1 }, { name: "user_revokedAt" });
sessionSchema.index({ refreshTokenHash: 1 }, { name: "refreshTokenHash" });
// MongoDB removes expired sessions automatically (TTL monitor runs ~every 60s).
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "expiresAt_ttl" });

export const SessionModel = model<Session>("Session", sessionSchema);
