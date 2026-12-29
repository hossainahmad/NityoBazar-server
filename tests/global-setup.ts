import { MongoMemoryReplSet } from "mongodb-memory-server";
import type { TestProject } from "vitest/node";

/**
 * Starts one in-memory MongoDB replica set for the whole test run. Individual
 * test files connect Mongoose to their own randomly named database on this
 * server, so files can run in parallel without sharing data. A single-member
 * replica set is required so order placement can use multi-document
 * transactions (stock decrement + order/payment writes roll back atomically).
 *
 * MongoDB 7.0 is pinned because MongoDB 6.0 builds crashed the Windows host
 * under parallel test load (access violation in the replset coordinator), while
 * MongoDB 8.3+ Windows builds need a newer Windows runtime/entrypoint than this
 * host provides. The binary is cached outside the repo and downloaded
 * automatically on first use (requires the VC++ 2015-2022 x64 runtime).
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  process.env.MONGOMS_VERSION ??= "7.0.28";

  const mongo = await MongoMemoryReplSet.create({
    replSet: { count: 1, dbName: "nityobazar_test" },
  });

  // Vitest's ProvidedContext is intentionally not module-augmented here (the
  // interface is re-exported); tests read the value via tests/helpers/context.ts.
  (project.provide as unknown as (key: string, value: string) => void)("mongoUri", mongo.getUri());

  return async () => {
    await mongo.stop();
  };
}
