import "dotenv/config";
import { z } from "zod";

/**
 * Environment schema — Phase 2 foundation.
 *
 * Only variables required by the running foundation live here. Phase 3 extends
 * this schema with MongoDB, JWT, OAuth, Cloudinary, SSLCommerz, Gemini and
 * email settings (see server/.env.example). Secrets are validated at boot so a
 * misconfigured deployment fails fast instead of failing at request time.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CLIENT_ORIGIN: z.url().default("http://localhost:3000"),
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
