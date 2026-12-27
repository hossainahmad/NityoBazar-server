import { Schema, model } from "mongoose";
import type { Types } from "mongoose";

export interface Store {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  description?: string | null;
  logoUrl?: string | null;
  coverUrl?: string | null;
  address: string;
  phone: string;
  isActive: boolean;
  /** Assigned store manager. One store per manager, one manager per store. */
  manager?: Types.ObjectId | null;
  openingHours?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const storeSchema = new Schema<Store>(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 120, match: [SLUG_PATTERN, "Slug must contain lowercase letters, numbers and single hyphens only."] },
    description: { type: String, trim: true, maxlength: 1000, default: null },
    logoUrl: { type: String, trim: true, maxlength: 500, default: null },
    coverUrl: { type: String, trim: true, maxlength: 500, default: null },
    address: { type: String, required: true, trim: true, maxlength: 300 },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    isActive: { type: Boolean, default: true },
    manager: { type: Schema.Types.ObjectId, ref: "User", default: null },
    openingHours: { type: String, trim: true, maxlength: 120, default: null },
  },
  { timestamps: true, versionKey: false },
);

storeSchema.index({ slug: 1 }, { unique: true, name: "slug_unique" });
// One manager can own at most one store; unassigned stores (manager: null) are excluded.
storeSchema.index(
  { manager: 1 },
  {
    unique: true,
    partialFilterExpression: { manager: { $type: "objectId" } },
    name: "manager_unique",
  },
);
storeSchema.index({ isActive: 1 }, { name: "isActive" });

export const StoreModel = model<Store>("Store", storeSchema);
