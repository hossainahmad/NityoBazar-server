import { Schema, model } from "mongoose";
import type { Types } from "mongoose";

export const USER_ROLES = ["customer", "manager", "admin"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const USER_STATUSES = ["active", "pending", "inactive"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const AUTH_PROVIDERS = ["local", "google"] as const;
export type AuthProvider = (typeof AUTH_PROVIDERS)[number];

export interface UserAddress {
  _id?: Types.ObjectId;
  label: string;
  recipient: string;
  phone: string;
  address: string;
  area?: string;
  city: string;
  postcode?: string;
  isDefault: boolean;
}

export interface User {
  _id: Types.ObjectId;
  name: string;
  email: string;
  /** bcrypt hash; never selected by default and never serialized. */
  passwordHash?: string | null;
  photoUrl?: string | null;
  role: UserRole;
  status: UserStatus;
  provider: AuthProvider;
  googleId?: string;
  phone?: string | null;
  addresses: UserAddress[];
  /** Incremented to invalidate every outstanding access/refresh token for the user. */
  tokenVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const addressSchema = new Schema<UserAddress>(
  {
    label: { type: String, trim: true, maxlength: 40, default: "Home" },
    recipient: { type: String, trim: true, maxlength: 80, required: true },
    phone: { type: String, trim: true, maxlength: 20, required: true },
    address: { type: String, trim: true, maxlength: 300, required: true },
    area: { type: String, trim: true, maxlength: 80 },
    city: { type: String, trim: true, maxlength: 80, default: "Dhaka" },
    postcode: { type: String, trim: true, maxlength: 10 },
    isDefault: { type: Boolean, default: false },
  },
  { _id: true },
);

const userSchema = new Schema<User>(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
      match: [EMAIL_PATTERN, "Invalid email address."],
    },
    passwordHash: { type: String, select: false, default: null },
    photoUrl: { type: String, trim: true, maxlength: 500, default: null },
    role: { type: String, enum: [...USER_ROLES], default: "customer", required: true },
    status: { type: String, enum: [...USER_STATUSES], default: "active", required: true },
    provider: { type: String, enum: [...AUTH_PROVIDERS], default: "local", required: true },
    googleId: { type: String, trim: true },
    phone: { type: String, trim: true, maxlength: 20, default: null },
    addresses: { type: [addressSchema], default: [] },
    tokenVersion: { type: Number, default: 0, required: true, min: 0 },
  },
  { timestamps: true, versionKey: false },
);

// Unique login identifier.
userSchema.index({ email: 1 }, { unique: true, name: "email_unique" });
// Google accounts only: partial index ignores documents without a googleId.
userSchema.index(
  { googleId: 1 },
  {
    unique: true,
    partialFilterExpression: { googleId: { $type: "string" } },
    name: "googleId_unique",
  },
);
// Admin manager lists and role counts, newest first.
userSchema.index({ role: 1, status: 1, createdAt: -1 }, { name: "role_status_createdAt" });

export const UserModel = model<User>("User", userSchema);
