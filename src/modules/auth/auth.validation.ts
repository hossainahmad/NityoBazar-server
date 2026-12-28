import { z } from "zod";

/** bcrypt only incorporates the first 72 bytes of a password. */
export const PASSWORD_MAX_LENGTH = 72;

/** Email is trimmed and lower-cased so lookups are case-insensitive. */
export const emailSchema = z
  .string()
  .trim()
  .min(1, "Email is required.")
  .max(254, "Email must be at most 254 characters.")
  .pipe(z.email("Enter a valid email address."))
  .transform((value) => value.toLowerCase());

/** Registration/seed password policy from the specification. */
export const passwordSchema = z
  .string()
  .min(6, "Password must be at least 6 characters long.")
  .max(PASSWORD_MAX_LENGTH, "Password must be at most 72 characters long.")
  .regex(/[A-Z]/, "Password must contain at least one uppercase letter.")
  .regex(/[a-z]/, "Password must contain at least one lowercase letter.")
  .refine(
    (value) => Buffer.byteLength(value, "utf8") <= PASSWORD_MAX_LENGTH,
    "Password must be at most 72 bytes long.",
  );

const photoUrlSchema = z
  .string()
  .trim()
  .max(500, "Photo URL must be at most 500 characters.")
  .pipe(z.url("Photo URL must be a valid URL."))
  .refine((value) => /^https?:\/\//i.test(value), "Photo URL must start with http:// or https://.");

const optionalPhotoUrlSchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  photoUrlSchema.optional(),
);

export const registerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters.")
    .max(80, "Name must be at most 80 characters."),
  email: emailSchema,
  password: passwordSchema,
  // Never allow "admin" (or anything else) through self-registration.
  role: z.enum(["customer", "manager"], { error: "Role must be either customer or manager." }).default("customer"),
  photoUrl: optionalPhotoUrlSchema,
});

export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Password is required.").max(200, "Password is too long."),
});

export type LoginInput = z.infer<typeof loginSchema>;

export const forgotPasswordSchema = z.object({
  email: emailSchema,
});

export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z.object({
  token: z
    .string()
    .trim()
    .min(1, "Reset token is required.")
    .max(256, "Reset token is too long."),
  newPassword: passwordSchema,
});

export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
