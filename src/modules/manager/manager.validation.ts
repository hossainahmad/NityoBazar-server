import { z } from "zod";

import { ORDER_STATUSES } from "../orders/order.model.js";
import { MAX_PRICE_POISHA } from "../products/product.validation.js";

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;
export const MAX_PRODUCT_IMAGES = 6;
export const MAX_PRODUCT_STOCK = 1_000_000;
export const MAX_LOW_STOCK_THRESHOLD = 100_000;

const blankToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const blankToNull = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? null : value;

const objectIdSchema = z
  .string({ error: "Identifier is required." })
  .trim()
  .regex(OBJECT_ID_PATTERN, "Identifier is invalid.");

const optionalIdParamsSchema = z.object({
  id: objectIdSchema,
});
export const managerIdParamsSchema = optionalIdParamsSchema;

const searchQuerySchema = z.preprocess(
  blankToUndefined,
  z
    .string()
    .trim()
    .min(1, "Search must not be empty.")
    .max(100, "Search must be at most 100 characters.")
    .optional(),
);

const optionalSlugQuerySchema = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim() === ""
      ? undefined
      : typeof value === "string"
        ? value.trim().toLowerCase()
        : value,
  z
    .string()
    .regex(SLUG_PATTERN, "Category must be a valid slug (lowercase letters, numbers and hyphens).")
    .optional(),
);

const httpUrlSchema = z
  .string()
  .trim()
  .max(500, "URL must be at most 500 characters.")
  .pipe(z.url("Enter a valid URL."))
  .refine((value) => /^https?:\/\//i.test(value), "URL must start with http:// or https://.");

const optionalNullableUrlSchema = z.preprocess(
  blankToNull,
  z.union([httpUrlSchema, z.null()]).optional(),
);

const optionalNullableTextSchema = (max: number, label: string) =>
  z.preprocess(
    blankToNull,
    z
      .union([
        z.string().trim().max(max, `${label} must be at most ${max} characters.`),
        z.null(),
      ])
      .optional(),
  );

const priceSchema = z
  .number({
    error: (issue) =>
      issue.input === undefined ? "Price is required." : "Price must be a number of poisha.",
  })
  .int("Price must be a whole number of poisha.")
  .min(0, "Price cannot be negative.")
  .max(MAX_PRICE_POISHA, "Price is too large.");

const discountPriceSchema = z.preprocess(
  blankToNull,
  z.union([priceSchema, z.null()]).optional(),
);

const stockSchema = z
  .number({ error: "Stock quantity must be a number." })
  .int("Stock quantity must be a whole number.")
  .min(0, "Stock quantity cannot be negative.")
  .max(MAX_PRODUCT_STOCK, "Stock quantity is too large.");

const lowStockThresholdSchema = z
  .number({ error: "Low-stock threshold must be a number." })
  .int("Low-stock threshold must be a whole number.")
  .min(0, "Low-stock threshold cannot be negative.")
  .max(MAX_LOW_STOCK_THRESHOLD, "Low-stock threshold is too large.");

const imagesSchema = z
  .array(httpUrlSchema, { error: "Images must be a list of URLs." })
  .max(MAX_PRODUCT_IMAGES, `A product can have at most ${MAX_PRODUCT_IMAGES} images.`);

function validateDiscountPrice(
  value: { regularPrice?: number; discountedPrice?: number | null },
  ctx: z.RefinementCtx,
): void {
  if (
    value.discountedPrice !== undefined &&
    value.discountedPrice !== null &&
    value.regularPrice !== undefined &&
    value.discountedPrice > value.regularPrice
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["discountedPrice"],
      message: "Discounted price cannot be greater than the regular price.",
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

export const updateManagerStoreSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Store name must be at least 2 characters.")
      .max(120, "Store name must be at most 120 characters.")
      .optional(),
    description: optionalNullableTextSchema(1000, "Description"),
    logoUrl: optionalNullableUrlSchema,
    coverUrl: optionalNullableUrlSchema,
    address: z
      .string()
      .trim()
      .min(5, "Store address must be at least 5 characters.")
      .max(300, "Store address must be at most 300 characters.")
      .optional(),
    phone: z
      .string()
      .trim()
      .min(6, "Enter a valid phone number.")
      .max(20, "Phone number must be at most 20 characters.")
      .regex(/^[+0-9][0-9\s-]{5,19}$/, "Enter a valid phone number.")
      .optional(),
    openingHours: z.preprocess(
      blankToNull,
      z
        .union([
          z
            .string()
            .trim()
            .max(120, "Opening hours must be at most 120 characters."),
          z.null(),
        ])
        .optional(),
    ),
  })
  .refine(
    (value) => Object.values(value).some((field) => field !== undefined),
    { message: "Provide at least one store field to update." },
  );

export type UpdateManagerStoreInput = z.infer<typeof updateManagerStoreSchema>;

/* -------------------------------------------------------------------------- */
/* Products                                                                   */
/* -------------------------------------------------------------------------- */

const productFields = {
  name: z
    .string()
    .trim()
    .min(2, "Product name must be at least 2 characters.")
    .max(140, "Product name must be at most 140 characters."),
  category: objectIdSchema,
  description: z
    .string()
    .trim()
    .min(10, "Description must be at least 10 characters.")
    .max(3000, "Description must be at most 3000 characters."),
  unit: z
    .string()
    .trim()
    .min(1, "Unit is required.")
    .max(40, "Unit must be at most 40 characters."),
  regularPrice: priceSchema,
  discountedPrice: discountPriceSchema,
  stock: stockSchema,
  lowStockThreshold: lowStockThresholdSchema,
  images: imagesSchema,
  isActive: z.boolean({ error: "Active status must be true or false." }),
};

export const createManagerProductSchema = z
  .object({
    ...productFields,
    discountedPrice: discountPriceSchema,
    stock: stockSchema.default(0),
    lowStockThreshold: lowStockThresholdSchema.default(10),
    images: imagesSchema.default([]),
    isActive: z.boolean({ error: "Active status must be true or false." }).default(true),
  })
  .superRefine(validateDiscountPrice);

export type CreateManagerProductInput = z.infer<typeof createManagerProductSchema>;

export const updateManagerProductSchema = z
  .object({
    name: productFields.name.optional(),
    category: productFields.category.optional(),
    description: productFields.description.optional(),
    unit: productFields.unit.optional(),
    regularPrice: productFields.regularPrice.optional(),
    discountedPrice: discountPriceSchema,
    lowStockThreshold: productFields.lowStockThreshold.optional(),
    images: productFields.images.optional(),
    isActive: productFields.isActive.optional(),
  })
  .superRefine((value, ctx) => {
    const provided = Object.values(value).some((field) => field !== undefined);
    if (!provided) {
      ctx.addIssue({
        code: "custom",
        message: "Provide at least one product field to update.",
      });
    }
    validateDiscountPrice(value, ctx);
  });

export type UpdateManagerProductInput = z.infer<typeof updateManagerProductSchema>;

export const updateManagerInventorySchema = z.object({
  stock: stockSchema,
  lowStockThreshold: lowStockThresholdSchema.optional(),
});

export type UpdateManagerInventoryInput = z.infer<typeof updateManagerInventorySchema>;

export const MANAGER_PRODUCT_STATUSES = [
  "all",
  "in_stock",
  "low_stock",
  "out_of_stock",
  "inactive",
] as const;
export type ManagerProductStatus = (typeof MANAGER_PRODUCT_STATUSES)[number];

export const MANAGER_PRODUCT_SORTS = [
  "newest",
  "name_asc",
  "price_asc",
  "price_desc",
  "stock_asc",
  "stock_desc",
] as const;
export type ManagerProductSort = (typeof MANAGER_PRODUCT_SORTS)[number];

export const listManagerProductsQuerySchema = z.object({
  q: searchQuerySchema,
  category: optionalSlugQuerySchema,
  status: z
    .enum(MANAGER_PRODUCT_STATUSES, {
      error: `Status must be one of: ${MANAGER_PRODUCT_STATUSES.join(", ")}.`,
    })
    .default("all"),
  sort: z
    .enum(MANAGER_PRODUCT_SORTS, {
      error: `Sort must be one of: ${MANAGER_PRODUCT_SORTS.join(", ")}.`,
    })
    .default("newest"),
  page: z.coerce
    .number({ error: "Page must be a number." })
    .int("Page must be a whole number.")
    .min(1, "Page must be at least 1.")
    .default(1),
  limit: z.coerce
    .number({ error: "Limit must be a number." })
    .int("Limit must be a whole number.")
    .min(1, "Limit must be at least 1.")
    .max(48, "Limit must be at most 48.")
    .default(12),
});

export type ListManagerProductsQuery = z.infer<typeof listManagerProductsQuerySchema>;

/* -------------------------------------------------------------------------- */
/* Orders                                                                     */
/* -------------------------------------------------------------------------- */

export const MANAGER_ORDER_STATUS_FILTERS = ["all", ...ORDER_STATUSES] as const;

export const listManagerOrdersQuerySchema = z.object({
  q: searchQuerySchema,
  status: z
    .enum(MANAGER_ORDER_STATUS_FILTERS, {
      error: `Status must be one of: ${MANAGER_ORDER_STATUS_FILTERS.join(", ")}.`,
    })
    .default("all"),
  page: z.coerce
    .number({ error: "Page must be a number." })
    .int("Page must be a whole number.")
    .min(1, "Page must be at least 1.")
    .default(1),
  limit: z.coerce
    .number({ error: "Limit must be a number." })
    .int("Limit must be a whole number.")
    .min(1, "Limit must be at least 1.")
    .max(50, "Limit must be at most 50.")
    .default(10),
});

export type ListManagerOrdersQuery = z.infer<typeof listManagerOrdersQuerySchema>;

export const updateManagerOrderStatusSchema = z.object({
  status: z.enum(ORDER_STATUSES, {
    error: `Status must be one of: ${ORDER_STATUSES.join(", ")}.`,
  }),
  note: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .max(300, "Note must be at most 300 characters.")
      .optional(),
  ),
});

export type UpdateManagerOrderStatusInput = z.infer<typeof updateManagerOrderStatusSchema>;
