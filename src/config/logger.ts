import { randomUUID } from "node:crypto";

import pino, { type DestinationStream, type Logger } from "pino";
import { pinoHttp } from "pino-http";

import { env } from "./env.js";

/**
 * Sensitive keys that must never reach log output, whether logged directly by
 * application code or attached to structured objects. Values are replaced with
 * "[REDACTED]" by Pino's fast-redact.
 */
export const REDACTED_PATHS: string[] = [
  "password",
  "*.password",
  "passwordHash",
  "*.passwordHash",
  "newPassword",
  "*.newPassword",
  "currentPassword",
  "*.currentPassword",
  "token",
  "*.token",
  "accessToken",
  "*.accessToken",
  "refreshToken",
  "*.refreshToken",
  "idToken",
  "*.idToken",
  "cookie",
  "*.cookie",
  "authorization",
  "*.authorization",
  "req.headers.authorization",
  "req.headers.cookie",
  "res.headers['set-cookie']",
  "headers.authorization",
  "headers.cookie",
  "rawValidated",
  "*.rawValidated",
];

export interface CreateLoggerOptions {
  level?: string;
  destination?: DestinationStream;
}

/** Creates a Pino logger. Tests inject a memory destination to inspect output. */
export function createLogger(options: CreateLoggerOptions = {}): Logger {
  return pino(
    {
      level: options.level ?? env.LOG_LEVEL,
      base: { service: "nityobazar-api", env: env.NODE_ENV },
      redact: { paths: REDACTED_PATHS, censor: "[REDACTED]" },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    options.destination,
  );
}

export const logger: Logger = createLogger();

/**
 * HTTP access logger. Only the method, URL, request id and status code are
 * serialized — request headers, cookies and bodies are deliberately excluded.
 * Health probes are skipped to keep probe traffic out of the logs.
 */
export function createRequestLogger(log: Logger = logger) {
  return pinoHttp({
    logger: log,
    genReqId(req, res) {
      const header = req.headers["x-request-id"];
      const id =
        typeof header === "string" && header.length > 0 && header.length <= 64 ? header : randomUUID();
      res.setHeader("x-request-id", id);
      return id;
    },
    autoLogging: {
      ignore: (req) => {
        const path = (req.url ?? "").split("?")[0];
        return path === "/api/health" || path === "/api/health/";
      },
    },
    customLogLevel(_req, res, error) {
      if (error || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
    serializers: {
      req(req) {
        return { id: req.id, method: req.method, url: req.url };
      },
      res(res) {
        return { statusCode: res.statusCode };
      },
    },
  });
}
