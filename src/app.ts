import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";

import { env } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { healthRouter } from "./modules/health/health.routes.js";

/**
 * Builds the Express application without binding a port (so tests can use
 * supertest and the server entrypoint stays separate from app wiring).
 */
export function createApp(): Express {
  const app = express();

  app.disable("x-powered-by");
  // Exactly one reverse proxy (Render/Vercel/NGINX) sits in front in production.
  app.set("trust proxy", 1);

  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        // Same-origin requests and server-to-server calls have no Origin header.
        if (!origin || origin === env.CLIENT_ORIGIN) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));

  app.use("/api/health", healthRouter);

  // Feature routers are mounted under /api in later phases (see PROJECT_PLAN.md).

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

/** Singleton used by the server entrypoint. */
export const app = createApp();
