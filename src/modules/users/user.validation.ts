import { z } from "zod";

import { passwordSchema } from "../auth/auth.validation.js";

export const MAX_SAVED_ADDRESSES = 5;

const blankToNull = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? null : value;

const blankToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const phoneInputSchema = z
  .string()
  .trim()
  .min(6, "Enter a valid phone number.")
  .max(20, "Phone number must be at most 20 characters.")
  .regex(/^[+0-9][0-9\s-]{5,19}$/, "Enter a valid phone number.");

const photoUrlInputSchema = z
  .string()
  .trim()
  .max(500, "Photo URL must be at most 500 characters.")
  .pipe(z.url("Photo URL must be a valid URL."))
  .refine((value) => /^https?:\/\//i.test(value), "Photo URL must start with http:// or https://.");

export const updateProfileSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Name must be at least 2 characters.")
      .max(80, "Name must be at most 80 characters.")
      .optional(),
    photoUrl: z.preprocess(
      blankToNull,
      z.union([photoUrlInputSchema, z.null()]).optional(),
    ),
    phone: z.preprocess(
      blankToNull,
      z.union([phoneInputSchema, z.null()]).optional(),
    ),
  })
  .refine(
    (value) =>
      value.name !== undefined || value.photoUrl !== undefined || value.phone !== undefined,
    { message: "Provide at least one profile field to update." },
  );

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required.").max(200, "Password is too long."),
  newPassword: passwordSchema,
});

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const addressInputSchema = z.object({
  label: z.string().trim().min(1, "Label is required.").max(40, "Label is too long.").default("Home"),
  recipient: z
    .string()
    .trim()
    .min(2, "Recipient name must be at least 2 characters.")
    .max(80, "Recipient name is too long."),
  phone: phoneInputSchema,
  address: z
    .string()
    .trim()
    .min(5, "Address must be at least 5 characters.")
    .max(300, "Address must be at most 300 characters."),
  area: z.preprocess(
    blankToUndefined,
    z.string().trim().max(80, "Area must be at most 80 characters.").optional(),
  ),
  city: z.string().trim().min(1, "City is required.").max(80, "City is too long.").default("Dhaka"),
  postcode: z.preprocess(
    blankToUndefined,
    z.string().trim().max(10, "Postcode must be at most 10 characters.").optional(),
  ),
  isDefault: z.boolean().default(false),
});

export const updateAddressesSchema = z.object({
  addresses: z
    .array(addressInputSchema)
    .max(MAX_SAVED_ADDRESSES, `You can save at most ${MAX_SAVED_ADDRESSES} delivery addresses.`)
    .superRefine((addresses, ctx) => {
      if (addresses.filter((address) => address.isDefault).length > 1) {
        ctx.addIssue({
          code: "custom",
          message: "Only one delivery address can be the default.",
        });
      }
    }),
});

export type UpdateAddressesInput = z.infer<typeof updateAddressesSchema>;
