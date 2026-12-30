import { injectMongoUri } from "./helpers/context.js";

/**
 * Baseline environment for automated tests. Runs before any test module is
 * imported, so `config/env.ts` validates these values when the app loads.
 * Secrets below are obviously fake test-only values.
 */
const providedUri = injectMongoUri();
const mongoUri = providedUri ?? process.env.MONGODB_URI;

if (!mongoUri) {
  throw new Error("Test MongoDB URI is missing. Did tests/global-setup.ts run?");
}

process.env.NODE_ENV = "test";
process.env.PORT ??= "4000";
process.env.CLIENT_ORIGIN = "http://localhost:3000";
process.env.API_PUBLIC_URL = "http://localhost:4000";
process.env.LOG_LEVEL = "silent";
process.env.MONGODB_URI = mongoUri;

process.env.JWT_ACCESS_SECRET = "test-only-access-secret-0123456789-abcdefghijklmnopqrstuvwxyz";
process.env.JWT_REFRESH_SECRET = "test-only-refresh-secret-9876543210-zyxwvutsrqponmlkjihgfedcba";
process.env.ACCESS_TOKEN_TTL_MINUTES = "15";
process.env.REFRESH_TOKEN_TTL_DAYS = "30";
process.env.BCRYPT_ROUNDS = "10";
// Keep cookies non-Secure in HTTP tests; production defaults to Secure cookies.
process.env.COOKIE_SECURE = "false";

process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";
process.env.GOOGLE_CALLBACK_URL = "http://localhost:4000/api/auth/google/callback";

process.env.CLOUDINARY_CLOUD_NAME = "";
process.env.CLOUDINARY_API_KEY = "";
process.env.CLOUDINARY_API_SECRET = "";

process.env.SMTP_HOST = "";
process.env.SMTP_PORT = "587";
process.env.SMTP_USER = "";
process.env.SMTP_PASS = "";
process.env.MAIL_FROM = "NityoBazar <no-reply@nityobazar.test>";

process.env.SSLCOMMERZ_STORE_ID = "";
process.env.SSLCOMMERZ_STORE_PASSWORD = "";
process.env.SSLCOMMERZ_IS_SANDBOX = "true";

process.env.GEMINI_API_KEY = "";
process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
process.env.AI_DAILY_MESSAGE_LIMIT = "30";

process.env.DELIVERY_FEE_POISHA = "6000";
process.env.FREE_DELIVERY_THRESHOLD_POISHA = "150000";

// Generous defaults so feature tests do not trip limiters; rate-limit tests
// pass explicit small limits through createApp options.
process.env.RATE_LIMIT_WINDOW_MINUTES = "15";
process.env.RATE_LIMIT_MAX = "100000";
process.env.AUTH_RATE_LIMIT_MAX = "100000";
process.env.UPLOAD_RATE_LIMIT_MAX = "100000";
process.env.AI_RATE_LIMIT_MAX = "100000";
