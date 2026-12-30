/**
 * End-to-end API launcher for the Playwright suite.
 *
 * Runs the *compiled* production server (`dist/`, NODE_ENV=production, real
 * HTTP + cookies) against a disposable in-memory MongoDB instance, so the E2E
 * suite exercises the real Express stack without requiring a local MongoDB or
 * any cloud credentials. External integrations stay explicitly unconfigured
 * (Google sign-in → 503, uploads → 503) instead of being faked.
 *
 * Build the server first (`npm run build`). Run this script from the server
 * repository when the separate NityoBazar client E2E suite needs an API on
 * :4000, or let Playwright launch it via E2E_API_COMMAND.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const appEntry = fileURLToPath(new URL("../dist/app.js", import.meta.url));
if (!existsSync(appEntry)) {
  console.error("[e2e-api] Compiled server not found at dist/. Run `npm run build` first.");
  process.exit(1);
}

// MongoDB 7.0 is pinned for the same Windows compatibility reason as the Vitest
// global setup (6.0 crashed under parallel test load; 8.3+ needs a newer
// Windows entrypoint/runtime than this host provides).
process.env.MONGOMS_VERSION ??= "7.0.28";

const port = Number(process.env.PORT ?? 4000);
const clientOrigin = process.env.CLIENT_ORIGIN ?? "http://localhost:3000";

// The app validates its environment eagerly when dist/config/env.js loads, so
// every value it needs must be in place before the dynamic imports below.
/** Sets a default when a variable is missing or blank (empty env vars are common in CI). */
const ensure = (key, value) => {
  if (!process.env[key] || process.env[key].trim() === "") process.env[key] = value;
};

ensure("NODE_ENV", "production");
ensure("PORT", String(port));
ensure("CLIENT_ORIGIN", clientOrigin);
ensure("LOG_LEVEL", "warn");
ensure("BCRYPT_ROUNDS", "10");
// The E2E suite sends hundreds of requests from one loopback IP (browser +
// Next.js server-side renders); raise the production default rate limits so
// the functional assertions are not throttled. Unit/integration tests cover
// the real limiter behaviour directly.
ensure("RATE_LIMIT_MAX", "100000");
ensure("AUTH_RATE_LIMIT_MAX", "100000");
ensure("UPLOAD_RATE_LIMIT_MAX", "100000");
ensure("AI_RATE_LIMIT_MAX", "100000");
// Plain-HTTP localhost E2E: cookies are httpOnly + SameSite=Lax but not Secure.
ensure("COOKIE_SECURE", "false");
// Obviously fake, E2E-only JWT secrets (distinct, each > 32 characters).
ensure("JWT_ACCESS_SECRET", "e2e-only-access-secret-0123456789-abcdefghijklmnopqrstuvwxyz");
ensure("JWT_REFRESH_SECRET", "e2e-only-refresh-secret-9876543210-zyxwvutsrqponmlkjihgfedcba");
process.env.PORT = String(port);
process.env.API_PUBLIC_URL = `http://localhost:${port}`;
// External integrations are intentionally not configured for E2E runs:
// Google sign-in -> 503, uploads -> 503, SSLCommerz -> 503 and password-reset
// email delivery is logged (production-like server still has no live secrets).
process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";
process.env.CLOUDINARY_CLOUD_NAME = "";
process.env.CLOUDINARY_API_KEY = "";
process.env.CLOUDINARY_API_SECRET = "";
process.env.SMTP_HOST = "";
process.env.SMTP_USER = "";
process.env.SMTP_PASS = "";
process.env.SSLCOMMERZ_STORE_ID = "";
process.env.SSLCOMMERZ_STORE_PASSWORD = "";
// Shopping assistant stays explicitly unconfigured for E2E (503 AI_NOT_CONFIGURED).
process.env.GEMINI_API_KEY = "";

const { MongoMemoryReplSet } = await import("mongodb-memory-server");

let mongo = null;
let server = null;
let disconnectDatabase = null;
let shuttingDown = false;

async function shutdown(exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;

  const forceExit = setTimeout(() => process.exit(exitCode), 8_000);
  forceExit.unref();

  try {
    if (server) {
      await new Promise((resolve) => server.close(() => resolve()));
    }
    if (disconnectDatabase) {
      await disconnectDatabase().catch(() => undefined);
    }
    if (mongo) {
      await mongo.stop().catch(() => undefined);
    }
  } finally {
    clearTimeout(forceExit);
    process.exit(exitCode);
  }
}

process.on("SIGINT", () => {
  void shutdown(0);
});
process.on("SIGTERM", () => {
  void shutdown(0);
});

try {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, dbName: "nityobazar_e2e" } });
  process.env.MONGODB_URI = mongo.getUri("nityobazar_e2e");

  const { createApp } = await import("../dist/app.js");
  const database = await import("../dist/config/database.js");
  const { logger } = await import("../dist/config/logger.js");
  disconnectDatabase = database.disconnectDatabase;

  await database.connectDatabase(process.env.MONGODB_URI);

  // Seed the demo catalogue (8 categories, 5 stores, 40 products) into the
  // disposable database so the public website has real backend data in E2E.
  const { seedCatalogue } = await import("../dist/seed/seed-catalogue.service.js");
  const seeded = await seedCatalogue();
  console.log(
    `[e2e-api] Demo catalogue seeded: ${seeded.categories.total} categories, ${seeded.stores.total} stores, ${seeded.products.total} products`,
  );

  // E2E-only store manager assigned to the seeded "Shonali Bazar" store.
  // Credentials are intentionally fixed and public for the disposable test
  // database (manager.e2e@nityobazar.test / Password1); never created in
  // production seeding.
  const { UserModel } = await import("../dist/modules/users/user.model.js");
  const { StoreModel } = await import("../dist/modules/stores/store.model.js");
  const { hashPassword } = await import("../dist/lib/password.js");
  const e2eManager = await UserModel.create({
    name: "E2E Store Manager",
    email: "manager.e2e@nityobazar.test",
    passwordHash: await hashPassword("Password1"),
    role: "manager",
    status: "active",
    provider: "local",
  });
  const assignedStore = await StoreModel.findOneAndUpdate(
    { slug: "shonali-bazar" },
    { $set: { manager: e2eManager._id } },
    { new: true },
  );
  if (!assignedStore) {
    throw new Error("Seeded store 'shonali-bazar' was not found for the E2E manager.");
  }
  console.log(
    `[e2e-api] E2E manager ready: ${e2eManager.email} → store ${assignedStore.slug}`,
  );

  // E2E-only administrator for the admin workspace / manager-approval tests.
  // Fixed public credentials are safe only because this database is disposable.
  const e2eAdmin = await UserModel.create({
    name: "E2E Administrator",
    email: "admin.e2e@nityobazar.test",
    passwordHash: await hashPassword("Password1"),
    role: "admin",
    status: "active",
    provider: "local",
  });
  console.log(`[e2e-api] E2E admin ready: ${e2eAdmin.email}`);

  const app = createApp({ logger });
  server = app.listen(port, () => {
    console.log(`[e2e-api] NityoBazar API listening on http://localhost:${port} (in-memory MongoDB)`);
  });
  server.on("error", (error) => {
    console.error(`[e2e-api] HTTP server error: ${error.message}`);
    void shutdown(1);
  });
} catch (error) {
  console.error("[e2e-api] Failed to start:", error instanceof Error ? error.message : error);
  await shutdown(1);
}
