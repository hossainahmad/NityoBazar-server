import { Schema, model } from "mongoose";
import type { Types } from "mongoose";

/** Product prices are integer poisha (1 BDT = 100 poisha). */
export interface Product {
  _id: Types.ObjectId;
  store: Types.ObjectId;
  category: Types.ObjectId;
  name: string;
  slug: string;
  description: string;
  images: string[];
  /** Human-readable selling unit, e.g. "1 kg", "500 g", "1 L", "12 pcs". */
  unit: string;
  regularPrice: number;
  discountedPrice?: number | null;
  stock: number;
  lowStockThreshold: number;
  isActive: boolean;
  createdBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_PRICE_POISHA = 100_000_000; // ৳10,00,000

const productSchema = new Schema<Product>(
  {
    store: { type: Schema.Types.ObjectId, ref: "Store", required: true },
    category: { type: Schema.Types.ObjectId, ref: "Category", required: true },
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 140 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 160, match: [SLUG_PATTERN, "Slug must contain lowercase letters, numbers and single hyphens only."] },
    description: { type: String, required: true, trim: true, minlength: 10, maxlength: 3000 },
    images: {
      type: [
        {
          type: String,
          trim: true,
          maxlength: 500,
          match: [/^https?:\/\//, "Image URLs must start with http:// or https://."],
        },
      ],
      default: [],
      validate: {
        validator: (images: string[]) => images.length <= 6,
        message: "A product can have at most 6 images.",
      },
    },
    unit: { type: String, required: true, trim: true, maxlength: 40 },
    regularPrice: {
      type: Number,
      required: true,
      min: [0, "Regular price cannot be negative."],
      max: [MAX_PRICE_POISHA, "Regular price is too large."],
      validate: { validator: Number.isInteger, message: "Regular price must be an integer number of poisha." },
    },
    discountedPrice: {
      type: Number,
      default: null,
      min: [0, "Discounted price cannot be negative."] as [number, string],
      max: [MAX_PRICE_POISHA, "Discounted price is too large."] as [number, string],
      validate: {
        validator(value: number | null | undefined): boolean {
          if (value == null) return true;
          const doc = this as unknown as Product;
          return Number.isInteger(value) && (doc.regularPrice == null || value <= doc.regularPrice);
        },
        message(props: { value?: number | null }): string {
          const value = props.value;
          return value != null && !Number.isInteger(value)
            ? "Discounted price must be an integer number of poisha."
            : "Discounted price cannot be greater than the regular price.";
        },
      },
    },
    stock: {
      type: Number,
      default: 0,
      min: [0, "Stock cannot be negative."],
      max: [1_000_000, "Stock quantity is too large."],
      validate: { validator: Number.isInteger, message: "Stock must be an integer." },
    },
    lowStockThreshold: {
      type: Number,
      default: 10,
      min: [0, "Low-stock threshold cannot be negative."],
      max: [100_000, "Low-stock threshold is too large."],
      validate: { validator: Number.isInteger, message: "Low-stock threshold must be an integer." },
    },
    isActive: { type: Boolean, default: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, versionKey: false },
);

productSchema.index({ slug: 1 }, { unique: true, name: "slug_unique" });
productSchema.index({ store: 1, isActive: 1 }, { name: "store_isActive" });
productSchema.index({ category: 1, isActive: 1 }, { name: "category_isActive" });
productSchema.index({ regularPrice: 1 }, { name: "regularPrice" });
productSchema.index({ stock: 1 }, { name: "stock" });
productSchema.index({ createdAt: -1 }, { name: "createdAt_desc" });
productSchema.index(
  { name: "text", description: "text" },
  { weights: { name: 10, description: 3 }, name: "product_text" },
);

export const ProductModel = model<Product>("Product", productSchema);
