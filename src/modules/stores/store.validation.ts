import { z } from "zod";

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const STORE_SORTS = ["popular", "name"] as const;

export type StoreSort = (typeof STORE_SORTS)[number];

export const listStoresQuerySchema = z.object({
  sort: z
    .enum(STORE_SORTS, { error: `Sort must be one of: ${STORE_SORTS.join(", ")}.` })
    .default("popular"),
  limit: z.coerce
    .number({ error: "Limit must be a number." })
    .int("Limit must be a whole number.")
    .min(1, "Limit must be at least 1.")
    .max(48, "Limit must be at most 48.")
    .default(12),
});

export type ListStoresQuery = z.infer<typeof listStoresQuerySchema>;

export const storeSlugParamsSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(SLUG_PATTERN, "Store slug is not valid."),
});
