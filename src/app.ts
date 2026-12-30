import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express, type RequestHandler } from "express";
import helmetModule from "helmet";
import type { Logger } from "pino";

import { connectDatabase } from "./config/database.js";
import { allowedOrigins, env } from "./config/env.js";
import { createRequestLogger, logger as defaultLogger } from "./config/logger.js";
import { AppError } from "./lib/app-error.js";
import { createSmtpEmailSender, type EmailSender } from "./lib/email-sender.js";
import { createErrorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { createRateLimiters, type RateLimitOptions } from "./middleware/rate-limit.js";
import { verifyRequestOrigin } from "./middleware/verify-origin.js";
import { createAdminRouter } from "./modules/admin/admin.routes.js";
import { createAiRouter } from "./modules/ai/ai.routes.js";
import { createGeminiChatClient, type AiChatClient } from "./modules/ai/ai.gemini.js";
import { createAuthRouter } from "./modules/auth/auth.routes.js";
import { createGoogleOAuthClient, type GoogleOAuthClient } from "./modules/auth/google-oauth.js";
import { createCartRouter } from "./modules/carts/cart.routes.js";
import { createCategoriesRouter } from "./modules/categories/category.routes.js";
import { healthRouter } from "./modules/health/health.routes.js";
import { createManagerRouter } from "./modules/manager/manager.routes.js";
import { createOrdersRouter } from "./modules/orders/order.routes.js";
import { createPaymentsRouter } from "./modules/payments/payment.routes.js";
import { createSslCommerzGateway, type SslCommerzGateway } from "./modules/payments/sslcommerz.gateway.js";
import { createStripeGateway, type StripeGateway } from "./modules/payments/stripe.gateway.js";
import { createProductsRouter } from "./modules/products/product.routes.js";
import { createStoresRouter } from "./modules/stores/store.routes.js";
import { createCloudinaryImageStorage, type ImageStorage } from "./modules/uploads/image-storage.js";
import { createUploadsRouter } from "./modules/uploads/uploads.routes.js";
import { createUsersRouter } from "./modules/users/user.routes.js";

// Vercel's backend TypeScript build resolves helmet's default export as a
// module namespace (its package exports map has no `types` condition), while
// local `tsc` sees the callable signature. The cast keeps both environments
// type-checking against the same runtime default export.
const helmet = helmetModule as unknown as () => RequestHandler;

export interface AppOptions {
  logger?: Logger;
  rateLimits?: RateLimitOptions;
  googleOAuth?: GoogleOAuthClient;
  imageStorage?: ImageStorage;
  emailSender?: EmailSender;
  sslCommerzGateway?: SslCommerzGateway;
  stripeGateway?: StripeGateway;
  aiChatClient?: AiChatClient;
  aiDailyMessageLimit?: number;
  /**
   * Connect to MongoDB lazily on the first request instead of waiting for the
   * process entrypoint to connect at boot. Used by serverless deployments
   * (Vercel), where the framework imports the default `app` export directly.
   */
  connectDatabaseOnRequest?: boolean;
}

/**
 * Builds the Express application without binding a port (so tests can use
 * supertest and the server entrypoint stays separate from app wiring).
 * External integrations (Google OAuth, Cloudinary, SMTP, SSLCommerz, Stripe) can be
 * injected for tests.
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
  const emailSender =
    options.emailSender ??
    createSmtpEmailSender({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
      from: env.MAIL_FROM,
    });
  const sslCommerzGateway =
    options.sslCommerzGateway ??
    createSslCommerzGateway({
      storeId: env.SSLCOMMERZ_STORE_ID,
      storePassword: env.SSLCOMMERZ_STORE_PASSWORD,
      sandbox: env.SSLCOMMERZ_IS_SANDBOX,
    });
  const stripeGateway =
    options.stripeGateway ??
    createStripeGateway({
      secretKey: env.STRIPE_SECRET_KEY,
      webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    });
  const aiChatClient =
    options.aiChatClient ??
    createGeminiChatClient({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL,
      logger: log,
    });
  const aiDailyMessageLimit = options.aiDailyMessageLimit ?? env.AI_DAILY_MESSAGE_LIMIT;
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
  app.use(
    "/api/payments/stripe/webhook",
    express.raw({ type: "application/json", limit: "1mb" }),
  );
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));

  // CSRF: Origin/Referer verification for unsafe methods + global rate limit.
  // Gateway callbacks are unauthenticated server-to-server POSTs validated via
  // the gateway API, so they are exempt from browser-origin checks (no cookies
  // are relied on there).
  const originCheck = verifyRequestOrigin(allowedOrigins);
  app.use("/api", (req, res, next) => {
    if (
      req.originalUrl.startsWith("/api/payments/sslcommerz/") ||
      req.originalUrl.startsWith("/api/payments/stripe/webhook")
    ) {
      next();
      return;
    }
    originCheck(req, res, next);
  });
  if (limiters.global) {
    app.use("/api", limiters.global);
  }

  if (options.connectDatabaseOnRequest) {
    app.use("/api", async (_req, _res, next) => {
      try {
        await connectDatabase(env.MONGODB_URI);
        next();
      } catch (error) {
        log.error(
          { err: error instanceof Error ? error.message : "Unknown MongoDB error" },
          "MongoDB connection failed while handling request",
        );
        next(
          new AppError(
            503,
            "SERVICE_UNAVAILABLE",
            "The service is temporarily unavailable. Please try again shortly.",
          ),
        );
      }
    });
  }

  app.use("/api/health", healthRouter);
  app.use(
    "/api/auth",
    ...(limiters.auth ? [limiters.auth] : []),
    createAuthRouter({ googleOAuth, emailSender, logger: log }),
  );
  app.use("/api/admin", createAdminRouter());
  app.use("/api/uploads", createUploadsRouter({ imageStorage, uploadLimiter: limiters.upload }));

  // Public catalogue (Phase 4): products, categories and stores.
  app.use("/api/products", createProductsRouter());
  app.use("/api/categories", createCategoriesRouter());
  app.use("/api/stores", createStoresRouter());

  // Customer features (Phase 5): profile, cart, orders and payments.
  app.use("/api/users", createUsersRouter());
  app.use("/api/cart", createCartRouter());
  app.use(
    "/api/orders",
    createOrdersRouter({ sslCommerzGateway, stripeGateway, logger: log }),
  );
  app.use(
    "/api/payments",
    createPaymentsRouter({ sslCommerzGateway, stripeGateway, logger: log }),
  );

  // Store manager features (Phase 6): own store, products, inventory and orders.
  app.use("/api/manager", createManagerRouter());

  // Shopping assistant (Phase 8): grounded Gemini chat and conversation history.
  app.use(
    "/api/ai",
    createAiRouter({
      chatClient: aiChatClient,
      dailyMessageLimit: aiDailyMessageLimit,
      chatLimiter: limiters.ai,
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(log));

  return app;
}

/**
 * Default app used by serverless platforms (Vercel detects this default export
 * and runs it as a single function, so connections are established lazily).
 * The long-running Node entrypoint in `server.ts` connects at boot instead.
 */
export const app = createApp({ connectDatabaseOnRequest: true });

export default app;
