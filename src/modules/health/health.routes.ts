import { Router } from "express";

import { sendSuccess } from "../../lib/api-response.js";

export const healthRouter: Router = Router();

/**
 * Liveness/readiness probe used by local dev, the client rewrite proxy,
 * deployment platforms and the e2e suite.
 */
healthRouter.get("/", (_req, res) => {
  sendSuccess(res, {
    status: "ok",
    service: "nityobazar-api",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
  });
});
