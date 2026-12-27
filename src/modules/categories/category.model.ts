import { Schema, model } from "mongoose";
import type { Types } from "mongoose";

export interface Category {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  description?: string | null;
  imageUrl?: string | null;
  /** Lucide icon name rendered by clients, e.g. "carrot". */
  icon?: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const categorySchema = new Schema<Category>(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 80, match: [SLUG_PATTERN, "Slug must contain lowercase letters, numbers and single hyphens only."] },
    description: { type: String, trim: true, maxlength: 500, default: null },
    imageUrl: { type: String, trim: true, maxlength: 500, default: null },
    icon: { type: String, trim: true, maxlength: 50, default: null },
    isActive: { type: Boolean, default: true },
    sortOrder: {
      type: Number,
      default: 0,
      min: [0, "Sort order cannot be negative."],
      validate: { validator: Number.isInteger, message: "Sort order must be an integer." },
    },
  },
  { timestamps: true, versionKey: false },
);

categorySchema.index({ slug: 1 }, { unique: true, name: "slug_unique" });
categorySchema.index({ isActive: 1, sortOrder: 1 }, { name: "isActive_sortOrder" });

export const CategoryModel = model<Category>("Category", categorySchema);
