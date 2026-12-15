import { sql } from "drizzle-orm";
import { integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { tenants } from "./membership";

// Owner Shopify store connection. Store data itself is read live from Shopify, never copied here.
// Created at boot by ensureShopify() and by migrations/20261207_shopify_connections.sql; listed here so
// the publish diff (dev vs prod) never sees these tables as removed.
export const tenantShopifyConnections = pgTable("tenant_shopify_connections", {
  tenantId: uuid("tenant_id").primaryKey().references(() => tenants.id, { onDelete: "cascade" }),
  shop: text("shop"),
  tokenCiphertext: text("token_ciphertext"),
  refreshCiphertext: text("refresh_ciphertext"),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }),
  scopes: text("scopes"),
  status: text("status").notNull().default("disconnected"),
  generation: integer("generation").notNull().default(0),
  shopName: text("shop_name"),
  currency: text("currency"),
  connectedAt: timestamp("connected_at", { withTimezone: true }),
  disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("tenant_shopify_connections_shop").on(t.shop).where(sql`${t.status} = 'connected'`)]);

export const shopifyOAuthStates = pgTable("shopify_oauth_states", {
  stateHash: text("state_hash").primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  ownerId: uuid("owner_id").notNull(),
  sessionHash: text("session_hash").notNull(),
  shop: text("shop").notNull(),
  generation: integer("generation").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
});
