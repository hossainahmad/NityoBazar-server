import { randomBytes } from "node:crypto";

import mongoose from "mongoose";

import { injectMongoUri } from "./context.js";

/**
 * Connects the Mongoose singleton to a fresh, uniquely named database on the
 * shared in-memory MongoDB server (see tests/global-setup.ts). Each test file
 * calls this in `beforeAll`, so parallel files never see each other's data.
 */
export async function connectTestDatabase(label: string): Promise<void> {
  const baseUri = injectMongoUri() ?? process.env.MONGODB_URI;
  if (!baseUri) {
    throw new Error("Test MongoDB URI is missing. Did tests/global-setup.ts run?");
  }

  const dbName = `nb_${label.replace(/[^a-z0-9]/gi, "_").toLowerCase()}_${randomBytes(4).toString("hex")}`;

  // Mirror the production connection settings from config/database.ts so tests
  // catch filters that sanitizeFilter would wrap at runtime.
  mongoose.set("sanitizeFilter", true);
  mongoose.set("strictQuery", true);

  await mongoose.connect(baseUri, { dbName });

  // Wait for every registered model's indexes to finish building so unique /
  // partial / TTL constraints are enforced from the first test.
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
}

/** Removes all documents while keeping collections and indexes intact. */
export async function clearTestDatabase(): Promise<void> {
  const collections = Object.values(mongoose.connection.collections);
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
}

/**
 * Closes the connection. Each test file connects to its own uniquely named
 * database on the throwaway in-memory server, so there is nothing to clean up
 * here and we intentionally avoid `dropDatabase()`: concurrent database drops
 * during parallel runs triggered a Windows replset coordinator crash (access
 * violation in ReplCoordExtern) even when every test had passed.
 */
export async function disconnectTestDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 0) return;
  await mongoose.disconnect();
}
