import { z } from "zod";

import { PAYMENT_METHODS } from "../orders/order.model.js";
import { TRANSACTION_STATUSES } from "../payments/transaction.model.js";
import { USER_STATUSES } from "../users/user.model.js";

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

const blankToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const blankToNull = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? null : value;

const optionalSearchSchema = z.preprocess(
  blankToUndefined,
  z.string().trim().max(100, "Search must be at most 100 characters.").optional(),
);

const pageSchema = z.coerce
  .number({ error: "Page must be a number." })
  .int("Page must be a whole number.")
  .min(1, "Page must be at least 1.")
  .default(1);

const limitSchema = (max = 100) =>
  z.coerce
    .number({ error: "Limit must be a number." })
    .int("Limit must be a whole number.")
    .min(1, "Limit must be at least 1.")
    .max(max, `Limit must be at most ${max}.`)
    .default(20);

const objectIdSchema = z
  .string({ error: "Identifier is required." })
  .trim()
  .regex(OBJECT_ID_PATTERN, "Identifier is invalid.");

export const listManagersQuerySchema = z.object({
  status: z.enum(USER_STATUSES, { error: "Status must be active, pending or inactive." }).optional(),
  search: optionalSearchSchema,
  page: z.coerce.number().int("Page must be a whole number.").min(1, "Page must be at least 1.").default(1),
  limit: z.coerce
    .number()
    .int("Limit must be a whole number.")
    .min(1, "Limit must be at least 1.")
    .max(100, "Limit must be at most 100.")
    .default(20),
});

export type ListManagersQuery = z.infer<typeof listManagersQuerySchema>;

export const managerIdParamsSchema = z.object({
  id: z.string().regex(/^[a-f\d]{24}$/i, "Manager id is not valid."),
});

export const updateManagerStatusSchema = z.object({
  status: z.enum(["active", "inactive"], { error: "Status must be active or inactive." }),
});

export type UpdateManagerStatusInput = z.infer<typeof updateManagerStatusSchema>;

/* -------------------------------------------------------------------------- */
/* Overview & analytics                                                       */
/* -------------------------------------------------------------------------- */

export const analyticsQuerySchema = z.object({
  days: z.coerce
    .number({ error: "Days must be a number." })
    .int("Days must be a whole number.")
    .min(7, "Days must be at least 7.")
    .max(90, "Days must be at most 90.")
    .default(14),
});

export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;

/* -------------------------------------------------------------------------- */
/* Stores                                                                     */
/* -------------------------------------------------------------------------- */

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

const storeFields = {
  name: z
    .string()
    .trim()
    .min(2, "Store name must be at least 2 characters.")
    .max(120, "Store name must be at most 120 characters."),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, "Slug must be at least 2 characters.")
    .max(120, "Slug must be at most 120 characters.")
    .regex(SLUG_PATTERN, "Slug must contain lowercase letters, numbers and single hyphens only."),
  description: optionalNullableTextSchema(1000, "Description"),
  logoUrl: optionalNullableUrlSchema,
  coverUrl: optionalNullableUrlSchema,
  address: z
    .string()
    .trim()
    .min(5, "Store address must be at least 5 characters.")
    .max(300, "Store address must be at most 300 characters."),
  phone: z
    .string()
    .trim()
    .min(6, "Enter a valid phone number.")
    .max(20, "Phone number must be at most 20 characters.")
    .regex(/^[+0-9][0-9\s-]{5,19}$/, "Enter a valid phone number."),
  openingHours: optionalNullableTextSchema(120, "Opening hours"),
  isActive: z.boolean({ error: "Active status must be true or false." }),
  managerId: z.preprocess(
    blankToNull,
    z.union([objectIdSchema, z.null()]).optional(),
  ),
};

export const listAdminStoresQuerySchema = z.object({
  search: optionalSearchSchema,
  status: z
    .enum(["all", "active", "inactive"], { error: "Status must be all, active or inactive." })
    .default("all"),
  page: pageSchema,
  limit: limitSchema(100),
});

export type ListAdminStoresQuery = z.infer<typeof listAdminStoresQuerySchema>;

export const createAdminStoreSchema = z.object({
  ...storeFields,
  isActive: storeFields.isActive.optional().default(true),
});

export type CreateAdminStoreInput = z.infer<typeof createAdminStoreSchema>;

export const updateAdminStoreSchema = z
  .object({
    name: storeFields.name.optional(),
    slug: storeFields.slug.optional(),
    description: storeFields.description,
    logoUrl: storeFields.logoUrl,
    coverUrl: storeFields.coverUrl,
    address: storeFields.address.optional(),
    phone: storeFields.phone.optional(),
    openingHours: storeFields.openingHours,
    isActive: storeFields.isActive.optional(),
    managerId: storeFields.managerId,
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: "Provide at least one store field to update.",
  });

export type UpdateAdminStoreInput = z.infer<typeof updateAdminStoreSchema>;

export const adminStoreIdParamsSchema = z.object({
  id: objectIdSchema,
});

/* -------------------------------------------------------------------------- */
/* Categories                                                                 */
/* -------------------------------------------------------------------------- */

const categoryFields = {
  name: z
    .string()
    .trim()
    .min(2, "Category name must be at least 2 characters.")
    .max(80, "Category name must be at most 80 characters."),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, "Slug must be at least 2 characters.")
    .max(80, "Slug must be at most 80 characters.")
    .regex(SLUG_PATTERN, "Slug must contain lowercase letters, numbers and single hyphens only."),
  description: optionalNullableTextSchema(500, "Description"),
  imageUrl: optionalNullableUrlSchema,
  icon: optionalNullableTextSchema(50, "Icon"),
  isActive: z.boolean({ error: "Active status must be true or false." }),
  sortOrder: z
    .number({ error: "Sort order must be a number." })
    .int("Sort order must be a whole number.")
    .min(0, "Sort order cannot be negative.")
    .max(100_000, "Sort order is too large."),
};

export const createAdminCategorySchema = z.object({
  ...categoryFields,
  isActive: categoryFields.isActive.optional().default(true),
  sortOrder: categoryFields.sortOrder.optional().default(0),
});

export type CreateAdminCategoryInput = z.infer<typeof createAdminCategorySchema>;

export const updateAdminCategorySchema = z
  .object({
    name: categoryFields.name.optional(),
    slug: categoryFields.slug.optional(),
    description: categoryFields.description,
    imageUrl: categoryFields.imageUrl,
    icon: categoryFields.icon,
    isActive: categoryFields.isActive.optional(),
    sortOrder: categoryFields.sortOrder.optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: "Provide at least one category field to update.",
  });

export type UpdateAdminCategoryInput = z.infer<typeof updateAdminCategorySchema>;

export const adminCategoryIdParamsSchema = z.object({
  id: objectIdSchema,
});

/* -------------------------------------------------------------------------- */
/* Transactions                                                               */
/* -------------------------------------------------------------------------- */

export const ADMIN_TRANSACTION_STATUS_FILTERS = ["all", ...TRANSACTION_STATUSES] as const;
export const ADMIN_TRANSACTION_METHOD_FILTERS = ["all", ...PAYMENT_METHODS] as const;

export const listAdminTransactionsQuerySchema = z.object({
  search: optionalSearchSchema,
  status: z
    .enum(ADMIN_TRANSACTION_STATUS_FILTERS, {
      error: `Status must be one of: ${ADMIN_TRANSACTION_STATUS_FILTERS.join(", ")}.`,
    })
    .default("all"),
  method: z
    .enum(ADMIN_TRANSACTION_METHOD_FILTERS, {
      error: `Method must be one of: ${ADMIN_TRANSACTION_METHOD_FILTERS.join(", ")}.`,
    })
    .default("all"),
  page: pageSchema,
  limit: limitSchema(100),
});

export type ListAdminTransactionsQuery = z.infer<typeof listAdminTransactionsQuerySchema>;
