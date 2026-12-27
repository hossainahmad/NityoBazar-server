import { createApp } from "./app.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";

async function main(): Promise<void> {
  await connectDatabase(env.MONGODB_URI);

  const app = createApp({ logger });
  const server = app.listen(env.PORT, () => {
    logger.info(
      { port: env.PORT, environment: env.NODE_ENV },
      `NityoBazar API listening on http://localhost:${env.PORT}`,
    );
  });

  let shuttingDown = false;

  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Shutdown signal received, closing server gracefully");

    // Do not hang forever if a connection refuses to close.
    const forceExit = setTimeout(() => {
      logger.error("Forced shutdown after timeout");
      process.exit(1);
    }, 10_000);
    forceExit.unref();

    server.close((error) => {
      void (async () => {
        if (error) {
          logger.error({ err: error }, "Error while closing HTTP server");
          process.exitCode = 1;
        }
        try {
          await disconnectDatabase();
        } catch (dbError) {
          logger.error({ err: dbError }, "Error while disconnecting from MongoDB");
          process.exitCode = 1;
        }
        clearTimeout(forceExit);
        process.exit(process.exitCode ?? 0);
      })();
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  logger.fatal(
    { error: error instanceof Error ? error.message : "Unknown error" },
    "Failed to start NityoBazar API",
  );
  process.exit(1);
});
