import {
  pgTable,
  text,
  uuid,
  jsonb,
  timestamp,
  boolean,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { tenants } from "./membership";
export const shift4Connections = pgTable("shift4_connections", {
  storeId: text("store_id").primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id),
  enabled: boolean("enabled").notNull().default(false),
  certified: boolean("certified").notNull().default(false),
  installed: boolean("installed").notNull().default(false),
  rewards: jsonb("rewards").notNull().default([]),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
// One row lock serializes each tenant's points operations across all locations/workers.
export const shift4Ledgers = pgTable("shift4_ledgers", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenants.id),
  state: jsonb("state").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
export const shift4Receipts = pgTable(
  "shift4_receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    signature: text("signature").notNull(),
    response: jsonb("response").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    signatureUnique: uniqueIndex("shift4_receipts_signature_unique").on(
      t.signature,
    ),
  }),
);
export const shift4Events = pgTable(
  "shift4_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    storeId: text("store_id").notNull(),
    operation: text("operation").notNull(),
    outcome: text("outcome").notNull(),
    code: text("code"),
    memberId: uuid("member_id"),
    purchaseId: text("purchase_id"),
    earnedUnits: text("earned_units"),
    spentUnits: text("spent_units"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    tenantTime: index("shift4_events_tenant_time").on(
      t.tenantId,
      t.createdAt.desc(),
    ),
  }),
);