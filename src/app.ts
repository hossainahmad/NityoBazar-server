import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import type { Logger } from "pino";

import { allowedOrigins, env } from "./config/env.js";
import { createRequestLogger, logger as defaultLogger } from "./config/logger.js";
import { createErrorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { createRateLimiters, type RateLimitOptions } from "./middleware/rate-limit.js";
import { verifyRequestOrigin } from "./middleware/verify-origin.js";
import { createAdminRouter } from "./modules/admin/admin.routes.js";
import { createAuthRouter } from "./modules/auth/auth.routes.js";
import { createGoogleOAuthClient, type GoogleOAuthClient } from "./modules/auth/google-oauth.js";
import { createCategoriesRouter } from "./modules/categories/category.routes.js";
import { healthRouter } from "./modules/health/health.routes.js";
import { createProductsRouter } from "./modules/products/product.routes.js";
import { createStoresRouter } from "./modules/stores/store.routes.js";
import { createCloudinaryImageStorage, type ImageStorage } from "./modules/uploads/image-storage.js";
import { createUploadsRouter } from "./modules/uploads/uploads.routes.js";

export interface AppOptions {
  logger?: Logger;
  rateLimits?: RateLimitOptions;
  googleOAuth?: GoogleOAuthClient;
  imageStorage?: ImageStorage;
}

/**
 * Builds the Express application without binding a port (so tests can use
 * supertest and the server entrypoint stays separate from app wiring).
 * External integrations (Google OAuth, Cloudinary) can be injected for tests.
 */
export function createApp(options: AppOptions = {}): Express {
  const log = options.logger ?? defaultLogger;
  const googleOAuth =
    options.googleOAuth ??
    createGoogleOAuthClient({
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      callbackUrl: env.GOOGLE_CALLBACK_URL,
    });
  const imageStorage =
    options.imageStorage ??
    createCloudinaryImageStorage({
      cloudName: env.CLOUDINARY_CLOUD_NAME,
      apiKey: env.CLOUDINARY_API_KEY,
      apiSecret: env.CLOUDINARY_API_SECRET,
    });
  const limiters = createRateLimiters(options.rateLimits);

  const app = express();

  app.disable("x-powered-by");
  // Exactly one reverse proxy (Render/Vercel/NGINX) sits in front in production.
  app.set("trust proxy", 1);

  app.use(createRequestLogger(log));
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        // Same-origin requests and server-to-server calls have no Origin header.
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );
  app.use(cookieParser());
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));

  // CSRF: Origin/Referer verification for unsafe methods + global rate limit.
  app.use("/api", verifyRequestOrigin(allowedOrigins));
  if (limiters.global) {
    app.use("/api", limiters.global);
  }

  app.use("/api/health", healthRouter);
  app.use(
    "/api/auth",
    ...(limiters.auth ? [limiters.auth] : []),
    createAuthRouter({ googleOAuth, logger: log }),
  );
  app.use("/api/admin", createAdminRouter());
  app.use("/api/uploads", createUploadsRouter({ imageStorage, uploadLimiter: limiters.upload }));

  // Public catalogue (Phase 4): products, categories and stores.
  app.use("/api/products", createProductsRouter());
  app.use("/api/categories", createCategoriesRouter());
  app.use("/api/stores", createStoresRouter());

  // Cart, order, payment and manager routers arrive in Phases 5–7.

  app.use(notFoundHandler);
  app.use(createErrorHandler(log));

  return app;
}

/** Singleton used by the server entrypoint and tests that need default wiring. */
export const app = createApp();
