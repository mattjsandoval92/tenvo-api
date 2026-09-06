import app from "./app";
import { logger } from "./lib/logger";
import { seedBaseline } from "./baseline-seed";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

async function start(): Promise<void> {
  if (process.env.RUN_SEED_ON_BOOT === "true") {
    logger.info("Running idempotent baseline seed");
    await seedBaseline();
    logger.info("Baseline seed complete");
  }

  app.listen(port, "0.0.0.0", (err) => {
    if (err) {
      logger.error({ err }, "Error listening on port");
      process.exit(1);
    }

    logger.info({ host: "0.0.0.0", port }, "Server listening");
  });
}

start().catch((error: unknown) => {
  logger.fatal({ error }, "Application startup failed");
  process.exit(1);
});
