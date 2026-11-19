import { pgTable, uuid, text, integer, boolean, timestamp, uniqueIndex, index, check, bigserial } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// Deliberately NOT a normal tenant/member workspace: test credentials cannot become staff/member sessions.
export const rewardsTestWorkspaces = pgTable("rewards_test_workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  key: text("key").notNull().unique(), environment: text("environment").notNull().default("sandbox"),
  synthetic: boolean("synthetic").notNull().default(true),
  merchantId: text("merchant_id").notNull(), locationId: text("location_id").notNull(),
  programId: text("program_id").notNull(), accountId: text("account_id"), customerId: text("customer_id"),
  provisionKey: uuid("provision_key").notNull().defaultRandom(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
  retiredBy: uuid("retired_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [check("rewards_test_workspace_is_sandbox", sql`${t.environment} = 'sandbox' AND ${t.synthetic} = true`)]);
export const rewardsTestWebhookEvents = pgTable("rewards_test_webhook_events", {
  id: bigserial("id", { mode: "bigint" }).primaryKey(),
  workspaceId: uuid("workspace_id").notNull().references(() => rewardsTestWorkspaces.id, { onDelete: "cascade" }),
  environment: text("environment").notNull().default("sandbox"),
  merchantId: text("merchant_id").notNull(),
  eventId: text("event_id").notNull(),
  eventType: text("event_type").notNull(),
  eventCreatedAt: timestamp("event_created_at", { withTimezone: true }).notNull(),
  loyaltyAccountId: text("loyalty_account_id"),
  scope: text("scope").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  check("rewards_test_webhook_events_sandbox_only", sql`${t.environment} = 'sandbox'`),
  check("rewards_test_webhook_events_scope_check", sql`${t.scope} IN ('account','program')`),
  check("rewards_test_webhook_events_type_check", sql`${t.eventType} IN (
    'loyalty.event.created','loyalty.account.created','loyalty.account.updated','loyalty.account.deleted',
    'loyalty.program.created','loyalty.program.updated','loyalty.promotion.created','loyalty.promotion.updated'
  )`),
  uniqueIndex("rewards_test_webhook_events_environment_event_id").on(t.environment, t.eventId),
  index("rewards_test_webhook_events_workspace_cursor").on(t.workspaceId, t.environment, t.id),
  index("rewards_test_webhook_events_account_cursor").on(t.workspaceId, t.environment, t.loyaltyAccountId, t.id),
]);
export const rewardsTestPairings = pgTable("rewards_test_pairings", {
  id: uuid("id").primaryKey().defaultRandom(), workspaceId: uuid("workspace_id").notNull().references(() => rewardsTestWorkspaces.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull().unique(), name: text("name").notNull(), createdBy: uuid("created_by").notNull(),
  deviceMinutes: integer("device_minutes").notNull(), expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const rewardsTestDevices = pgTable("rewards_test_devices", {
  id: uuid("id").primaryKey().defaultRandom(), workspaceId: uuid("workspace_id").notNull().references(() => rewardsTestWorkspaces.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(), name: text("name").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(), revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const rewardsTestOperations = pgTable("rewards_test_operations", {
  id: uuid("id").primaryKey().defaultRandom(), workspaceId: uuid("workspace_id").notNull().references(() => rewardsTestWorkspaces.id, { onDelete: "cascade" }),
  deviceId: uuid("device_id").references(() => rewardsTestDevices.id),
  requestKey: uuid("request_key").notNull(), fingerprint: text("fingerprint").notNull(), kind: text("kind").notNull(),
  amountCents: integer("amount_cents").notNull(), tierId: text("tier_id"),
  state: text("state").notNull().default("pending"),
  orderId: text("order_id"), paymentId: text("payment_id"), rewardId: text("reward_id"),
  earnConfirmed: boolean("earn_confirmed").notNull().default(false),
  errorCode: text("error_code"), attempts: integer("attempts").notNull().default(0),
  leaseToken: uuid("lease_token"), leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  uniqueIndex("rewards_test_request_unique").on(t.workspaceId, t.requestKey),
  check("rewards_test_operation_kind", sql`${t.kind} IN ('purchase','redeem')`),
  check("rewards_test_operation_state", sql`${t.state} IN ('pending','confirmed','failed','needs_review')`),
  check("rewards_test_operation_amount", sql`${t.amountCents} BETWEEN 100 AND 10000`),
  index("rewards_test_pending_due").on(t.workspaceId, t.nextAttemptAt).where(sql`${t.state} = 'pending'`),
]);
export const rewardsTestThrottle = pgTable("rewards_test_throttle", {
  bucket: text("bucket").primaryKey(), count: integer("count").notNull(), expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
