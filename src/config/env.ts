import "dotenv/config";
import { z } from "zod";

/**
 * Environment schema — Phase 3 backend foundation.
 *
 * Core infrastructure (database + JWT secrets) is required at boot so a
 * misconfigured deployment fails fast. Optional integrations (Google OAuth,
 * Cloudinary) are validated for shape when present but may stay empty: their
 * endpoints answer with an explicit "not configured" error instead of faking
 * success. See server/.env.example for documentation of every variable.
 */

const isMongoUri = (value: string): boolean =>
  value.startsWith("mongodb://") || value.startsWith("mongodb+srv://");

/** Treats blank or whitespace-only values as "not configured". */
const blankToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : typeof value === "string" ? value.trim() : value;

const optionalString = z.preprocess(blankToUndefined, z.string().min(1).optional());
const optionalBoolean = z.preprocess(
  blankToUndefined,
  z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
);

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    CLIENT_ORIGIN: z.url().default("http://localhost:3000"),
    API_PUBLIC_URL: z.url().default("http://localhost:4000"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

    // --- Database ------------------------------------------------------------
    MONGODB_URI: z
      .string({ error: "MONGODB_URI is required." })
      .min(1, "MONGODB_URI is required.")
      .refine(isMongoUri, "MONGODB_URI must start with mongodb:// or mongodb+srv://."),

    // --- Authentication ------------------------------------------------------
    JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be at least 32 characters long."),
    JWT_REFRESH_SECRET: z.string().min(32, "JWT_REFRESH_SECRET must be at least 32 characters long."),
    ACCESS_TOKEN_TTL_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(14).default(12),
    /**
     * Cookies are Secure by default in production. Set COOKIE_SECURE=false only
     * for plain-HTTP local testing of a production build (e.g. Playwright).
     */
    COOKIE_SECURE: optionalBoolean,

    // --- Google OAuth (optional until credentials are supplied) --------------
    GOOGLE_CLIENT_ID: optionalString,
    GOOGLE_CLIENT_SECRET: optionalString,
    GOOGLE_CALLBACK_URL: z.url().default("http://localhost:4000/api/auth/google/callback"),

    // --- Cloudinary image storage (optional until credentials are supplied) --
    CLOUDINARY_CLOUD_NAME: optionalString,
    CLOUDINARY_API_KEY: optionalString,
    CLOUDINARY_API_SECRET: optionalString,

    // --- Email delivery for password resets (optional) ------------------------
    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,
    MAIL_FROM: z.string().trim().min(1).max(254).default("NityoBazar <no-reply@nityobazar.test>"),

    // --- SSLCommerz payments (optional until sandbox/live credentials exist) --
    SSLCOMMERZ_STORE_ID: optionalString,
    SSLCOMMERZ_STORE_PASSWORD: optionalString,
    SSLCOMMERZ_IS_SANDBOX: z
      .preprocess(
        blankToUndefined,
        z.enum(["true", "false"]).transform((value) => value === "true").optional(),
      )
      .transform((value) => value ?? true),

    // --- Stripe payments (optional until credentials are supplied) ----------
    STRIPE_SECRET_KEY: optionalString,
    STRIPE_WEBHOOK_SECRET: optionalString,

    // --- Gemini shopping assistant (optional until an API key is supplied) ---
    GEMINI_API_KEY: optionalString,
    GEMINI_MODEL: z.string().trim().min(1).max(100).default("gemini-3.5-flash-lite"),
    AI_DAILY_MESSAGE_LIMIT: z.coerce.number().int().min(1).max(1000).default(30),

    // --- Marketplace pricing defaults (integer poisha; mirrored on the client) -
    DELIVERY_FEE_POISHA: z.coerce.number().int().min(0).default(6000),
    FREE_DELIVERY_THRESHOLD_POISHA: z.coerce.number().int().min(0).default(150000),

    // --- Rate limiting -------------------------------------------------------
    RATE_LIMIT_WINDOW_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(30),
    UPLOAD_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(40),
    AI_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(20),
  })
  .superRefine((value, ctx) => {
    if (value.JWT_ACCESS_SECRET === value.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: "custom",
        path: ["JWT_REFRESH_SECRET"],
        message: "JWT_REFRESH_SECRET must be different from JWT_ACCESS_SECRET.",
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    console.error("Invalid environment configuration:", z.prettifyError(result.error));
    throw new Error("Invalid environment configuration");
  }

  return result.data;
}

export const env = parseEnv();

/** True when the environment is production. */
export const isProduction = env.NODE_ENV === "production";

/**
 * Auth cookies are httpOnly + SameSite=Lax always; `Secure` follows NODE_ENV
 * unless explicitly overridden with COOKIE_SECURE.
 */
export const cookieSecure = env.COOKIE_SECURE ?? isProduction;

/** Fetch the list of browser origins allowed to call the API. */
export const allowedOrigins: string[] = Array.from(
  new Set([new URL(env.CLIENT_ORIGIN).origin, new URL(env.API_PUBLIC_URL).origin]),
);
