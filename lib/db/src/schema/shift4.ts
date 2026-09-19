import {
  pgTable,
  text,
  uuid,
  jsonb,
  timestamp,
  boolean,
  uniqueIndex,
  index,
  integer,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { locations, members, staffUsers, tenants } from "./membership";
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

/** Explicit, auditable staff changes to purchase points (never entitlements). */
export const purchasePointAdjustments = pgTable(
  "purchase_point_adjustments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    memberId: uuid("member_id").notNull().references(() => members.id, { onDelete: "cascade" }),
    staffUserId: uuid("staff_user_id").references(() => staffUsers.id, { onDelete: "set null" }),
    deltaUnits: integer("delta_units").notNull(),
    reason: text("reason").notNull(),
    beforeUnits: integer("before_units").notNull(),
    afterUnits: integer("after_units").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    fingerprint: text("fingerprint").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    idempotency: uniqueIndex("purchase_point_adjustments_tenant_idem_idx").on(t.tenantId, t.idempotencyKey),
    memberTime: index("purchase_point_adjustments_member_time_idx").on(t.tenantId, t.memberId, t.createdAt),
  }),
);

export const posTestMembers = pgTable(
  "pos_test_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    phone: text("phone").notNull(),
    name: text("name").notNull(),
    points: integer("points").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ tenantPhone: uniqueIndex("pos_test_members_tenant_phone_idx").on(t.tenantId, t.phone) }),
);

export const posTestTransactions = pgTable(
  "pos_test_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    memberId: uuid("member_id").notNull().references(() => posTestMembers.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    orderId: text("order_id"),
    deltaPoints: integer("delta_points").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    fingerprint: text("fingerprint").notNull().default(""),
    details: text("details").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    tenantIdempotency: uniqueIndex("pos_test_transactions_tenant_idem_idx").on(t.tenantId, t.idempotencyKey),
    tenantOrder: uniqueIndex("pos_test_transactions_tenant_order_idx").on(t.tenantId, t.orderId).where(sql`${t.action} = 'accrue'`),
    memberTime: index("pos_test_transactions_member_time_idx").on(t.tenantId, t.memberId, t.createdAt),
  }),
);

/** Durable purchase-points redemptions, independent of memberships. */
export const purchasePointRedemptions = pgTable(
  "purchase_point_redemptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    memberId: uuid("member_id").notNull().references(() => members.id, { onDelete: "cascade" }),
    locationId: uuid("location_id").notNull().references(() => locations.id, { onDelete: "restrict" }),
    staffUserId: uuid("staff_user_id").references(() => staffUsers.id, { onDelete: "set null" }),
    rewardId: text("reward_id").notNull(),
    points: integer("points").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    fingerprint: text("fingerprint").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    tenantIdempotency: uniqueIndex("purchase_point_redemptions_tenant_idem_idx").on(t.tenantId, t.idempotencyKey),
    memberTime: index("purchase_point_redemptions_member_time_idx").on(t.tenantId, t.memberId, t.createdAt),
  }),
);