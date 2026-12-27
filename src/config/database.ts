import mongoose from "mongoose";

import { logger } from "./logger.js";

export type DatabaseState = "connected" | "disconnected";

/** Current state of the default Mongoose connection. */
export function databaseState(): DatabaseState {
  return mongoose.connection.readyState === 1 ? "connected" : "disconnected";
}

let listenersRegistered = false;

function registerConnectionListeners(): void {
  if (listenersRegistered) return;
  listenersRegistered = true;

  mongoose.connection.on("disconnected", () => {
    logger.warn("MongoDB connection lost");
  });
  mongoose.connection.on("reconnected", () => {
    logger.info("MongoDB connection re-established");
  });
  mongoose.connection.on("error", (error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown MongoDB error";
    logger.error({ err: message }, "MongoDB connection error");
  });
}

/**
 * Connects Mongoose to MongoDB. Called once at boot (and by tests against an
 * in-memory server). Throws if the server cannot be reached within the timeout
 * so the process fails fast instead of serving requests without a database.
 */
export async function connectDatabase(uri: string): Promise<typeof mongoose> {
  // Defence in depth against NoSQL operator injection in query filters.
  mongoose.set("sanitizeFilter", true);
  mongoose.set("strictQuery", true);
  registerConnectionListeners();

  if (mongoose.connection.readyState === 1) {
    return mongoose;
  }

  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10_000,
    maxPoolSize: 10,
  });

  logger.info({ database: mongoose.connection.name }, "MongoDB connected");
  return mongoose;
}

/** Closes the default connection; safe to call when already disconnected. */
export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 0) return;
  await mongoose.disconnect();
  logger.info("MongoDB disconnected");
}
