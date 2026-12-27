import { Router } from "express";

import { databaseState } from "../../config/database.js";
import { sendSuccess, type ApiFailure } from "../../lib/api-response.js";

export const healthRouter: Router = Router();

/**
 * Readiness probe used by local dev, the client rewrite proxy, deployment
 * platforms and the e2e suite. Returns 503 until MongoDB is connected.
 */
healthRouter.get("/", (_req, res) => {
  if (databaseState() !== "connected") {
    const body: ApiFailure = {
      success: false,
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "The service is not ready to accept requests.",
      },
    };
    res.status(503).json(body);
    return;
  }

  sendSuccess(res, {
    status: "ok",
    service: "nityobazar-api",
    database: "connected",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
  });
});
