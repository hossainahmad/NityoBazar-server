import { z } from "zod";

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Upper bound shared with the product model (৳10,00,000 in poisha). */
export const MAX_PRICE_POISHA = 100_000_000;

export const PRODUCT_SORTS = [
  "relevance",
  "featured",
  "newest",
  "price_asc",
  "price_desc",
  "discount",
  "name_asc",
] as const;

export type ProductSort = (typeof PRODUCT_SORTS)[number];

const blankToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const optionalSearchSchema = z.preprocess(
  blankToUndefined,
  z
    .string()
    .trim()
    .min(1, "Search must not be empty.")
    .max(100, "Search must be at most 100 characters.")
    .optional(),
);

const optionalSlugSchema = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim() === ""
      ? undefined
      : typeof value === "string"
        ? value.trim().toLowerCase()
        : value,
  z
    .string()
    .regex(SLUG_PATTERN, "Filter must be a valid slug (lowercase letters, numbers and hyphens).")
    .optional(),
);

const optionalPriceSchema = z.preprocess(
  blankToUndefined,
  z.coerce
    .number({ error: "Price must be a number of poisha." })
    .int("Price must be a whole number of poisha.")
    .min(0, "Price cannot be negative.")
    .max(MAX_PRICE_POISHA, "Price is too large.")
    .optional(),
);

const optionalFlagSchema = z.preprocess(
  blankToUndefined,
  z
    .enum(["true", "false"], { error: "Filter must be true or false." })
    .transform((value) => value === "true")
    .optional(),
);

/**
 * Query contract for `GET /api/products`.
 *
 * - `q` searches product names (and descriptions) case-insensitively.
 * - `category` / `store` are slugs; `minPrice` / `maxPrice` are poisha and
 *   apply to the effective (discounted when active) selling price.
 * - `inStock=true` and `discounted=true` restrict results; `false` disables
 *   the filter.
 */
export const listProductsQuerySchema = z
  .object({
    q: optionalSearchSchema,
    category: optionalSlugSchema,
    store: optionalSlugSchema,
    minPrice: optionalPriceSchema,
    maxPrice: optionalPriceSchema,
    inStock: optionalFlagSchema,
    discounted: optionalFlagSchema,
    sort: z
      .enum(PRODUCT_SORTS, {
        error: `Sort must be one of: ${PRODUCT_SORTS.join(", ")}.`,
      })
      .default("relevance"),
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
  })
  .superRefine((value, ctx) => {
    if (value.minPrice !== undefined && value.maxPrice !== undefined && value.minPrice > value.maxPrice) {
      ctx.addIssue({
        code: "custom",
        path: ["maxPrice"],
        message: "maxPrice must be greater than or equal to minPrice.",
      });
    }
  });

export type ListProductsQuery = z.infer<typeof listProductsQuerySchema>;

export const productSlugParamsSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(SLUG_PATTERN, "Product slug is not valid."),
});
