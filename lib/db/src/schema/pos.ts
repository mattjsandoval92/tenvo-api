// Point-of-sale connections and purchases, for every POS (Clover today; Toast and others as partner access
// arrives). Purchases from any POS earn points through one intake. Mirrored by migrations/20261213_pos.sql.
import { pgTable, uuid, text, integer, timestamp, primaryKey, unique, check, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { members, tenants } from "./membership";

/** One row per business per POS: the merchant account and its encrypted OAuth tokens. */
export const tenantPosConnections = pgTable("tenant_pos_connections", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  merchantId: text("merchant_id"),
  tokenCiphertext: text("token_ciphertext"),
  refreshCiphertext: text("refresh_ciphertext"),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  status: text("status").notNull().default("disconnected"),
  connectedAt: timestamp("connected_at", { withTimezone: true }),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.provider] }),
  check("tenant_pos_connections_status_check", sql`${t.status} IN ('connected','disconnected','error')`),
  index("tenant_pos_connections_merchant").on(t.provider, t.merchantId),
]);

/** One-time OAuth states, bound to the business, the owner and their session. */
export const posOauthStates = pgTable("pos_oauth_states", {
  stateHash: text("state_hash").primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  ownerId: uuid("owner_id").notNull(),
  sessionHash: text("session_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
});

/**
 * Every purchase a POS reports, once (unique per business, POS and the POS's own id). Matched purchases
 * add points; a void takes them back. No customer contact details are stored here.
 */
export const posPurchases = pgTable("pos_purchases", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  externalId: text("external_id").notNull(),
  memberId: uuid("member_id").references(() => members.id, { onDelete: "set null" }),
  amountCents: integer("amount_cents").notNull(),
  eligibleCents: integer("eligible_cents").notNull(),
  currency: text("currency").notNull().default("USD"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  status: text("status").notNull(),
  pointsUnits: integer("points_units").notNull().default(0),
  reversedUnits: integer("reversed_units").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
}, (t) => [
  unique("pos_purchases_tenant_provider_external").on(t.tenantId, t.provider, t.externalId),
  check("pos_purchases_status_check", sql`${t.status} IN ('applied','unmatched','no_points','voided')`),
  check("pos_purchases_amounts_check", sql`${t.amountCents} >= 0 AND ${t.eligibleCents} >= 0 AND ${t.eligibleCents} <= ${t.amountCents}`),
  index("pos_purchases_member").on(t.tenantId, t.memberId),
]);
