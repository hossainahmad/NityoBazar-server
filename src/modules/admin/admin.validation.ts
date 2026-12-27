import { z } from "zod";

import { USER_STATUSES } from "../users/user.model.js";

const optionalSearchSchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().max(100, "Search must be at most 100 characters.").optional(),
);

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
