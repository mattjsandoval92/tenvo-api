import { backfillLegacyModules } from "./server/tenant-modules";
import {ensureMemberReviewLogins} from './server/member-review-auth';
import { ensureMemberDeletion } from "./server/member-lifecycle";
import { startAccountDeletionWorker } from "./server/member-deletion";
import { startWalletSyncWorker } from "./server/wallet/passes";
import {ensurePush,checkPushReceipts} from "./routes/push";
import {ensureMemberPreferences} from "./routes/member-preferences";
import { ensureShopify } from "./server/shopify-connection";
import { ensurePos } from "./server/pos/clover";
import { ensureInsights, flushTiming, pruneInsights } from "./server/insights";
import { captureException } from "./server/sentry";
import {ensureLaunchFeatures} from "./routes/launch-features";
import {ensureStaffVisits} from "./routes/staff-activity";
import { ensureSignupPreferences } from "./routes/signup";
import app from "./app";
import { logger } from "./lib/logger";
import { seedBaseline } from "./baseline-seed";
import { ensureSocialSettings } from "./server/social-settings";
import { synchronizeInstagramConnections } from "./server/instagram-connection";
import {renewSquareConnections} from "./server/square/connections";
import { startRewardsTestRecovery } from "./server/rewards-test/service";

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
 startRewardsTestRecovery();
 await ensureMemberDeletion();
 await ensureMemberReviewLogins();
 startAccountDeletionWorker();
 startWalletSyncWorker();
 await ensureSignupPreferences();
 await ensureSocialSettings();
  void renewSquareConnections();
  setInterval(renewSquareConnections,15*60*1000).unref();
  void synchronizeInstagramConnections();
  setInterval(synchronizeInstagramConnections, 60 * 60 * 1000).unref();
 await ensurePush();
 await ensureMemberPreferences();
 await ensureShopify();
 await ensurePos();
 await ensureInsights();
 // Reports crashes to Sentry (when SENTRY_DSN is set) without changing how the process exits.
 process.on("uncaughtExceptionMonitor", (error, origin) => captureException(error, undefined, { origin }));
 setInterval(() => void flushTiming(), 60_000).unref();
 void pruneInsights();
 setInterval(() => void pruneInsights(), 24 * 60 * 60 * 1000).unref();
 void checkPushReceipts();
 setInterval(checkPushReceipts,60000).unref();
 await ensureLaunchFeatures();
 // One-time: moves Hammer Burger's old hard-coded features into its module settings.
 await backfillLegacyModules();
  await ensureStaffVisits();
  if (process.env.DEV_ECHO_AUTH_CODE === "true") {
    if (process.env.NODE_ENV === "production") {
      logger.warn(
        { event: "dev_echo_auth_code_blocked" },
        "DEV_ECHO_AUTH_CODE IS SET BUT BLOCKED IN PRODUCTION",
      );
    } else {
      logger.warn(
        { event: "dev_echo_auth_code_enabled" },
        "WARNING: DEV_ECHO_AUTH_CODE IS ENABLED; PLAINTEXT AUTH CODES WILL BE RETURNED BY THE API",
      );
    }
  }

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
