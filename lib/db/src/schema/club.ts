import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { members, staffUsers, tenants, events } from "./membership";

/**
 * Codes and QR tokens are identification only; they are not authentication
 * credentials. Rows remain as tombstones if a member is removed.
 */
export const memberIdentifiers = pgTable(
  "member_identifiers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    memberId: uuid("member_id").references(() => members.id, {
      onDelete: "set null",
    }),
    lookupCode: text("lookup_code").notNull(),
    qrToken: text("qr_token").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex("member_identifiers_tenant_code_idx").on(
      table.tenantId,
      table.lookupCode,
    ),
    tenantQrUnique: uniqueIndex("member_identifiers_tenant_qr_idx").on(
      table.tenantId,
      table.qrToken,
    ),
    tenantMemberUnique: uniqueIndex("member_identifiers_tenant_member_idx")
      .on(table.tenantId, table.memberId)
      .where(sql`${table.memberId} IS NOT NULL`),
    validLookupCode: check(
      "member_identifiers_lookup_code_check",
      sql`${table.lookupCode} ~ '^[0-9]{4}$'`,
    ),
    validQrToken: check(
      "member_identifiers_qr_token_check",
      sql`length(${table.qrToken}) >= 32`,
    ),
  }),
);

export const clubCheckIns = pgTable(
  "club_check_ins",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    memberId: uuid("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    checkedInAt: timestamp("checked_in_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    staffUserId: uuid("staff_user_id").references(() => staffUsers.id, {
      onDelete: "set null",
    }),
  },
  (table) => ({
    tenantEventMemberUnique: uniqueIndex(
      "club_check_ins_tenant_event_member_idx",
    ).on(table.tenantId, table.eventId, table.memberId),
    tenantEventTime: index("club_check_ins_tenant_event_time_idx").on(
      table.tenantId,
      table.eventId,
      table.checkedInAt,
    ),
    tenantMemberTime: index("club_check_ins_tenant_member_time_idx").on(
      table.tenantId,
      table.memberId,
      table.checkedInAt,
    ),
  }),
);

/** Hashed staff/IP keys back a database fixed-window lookup limiter. */
export const clubLookupRateLimits = pgTable(
  "club_lookup_rate_limits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    keyHash: text("key_hash").notNull(),
    windowStartedAt: timestamp("window_started_at", {
      withTimezone: true,
    }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (table) => ({
    scopeKeyWindowUnique: uniqueIndex(
      "club_lookup_rate_limits_scope_key_window_idx",
    ).on(table.tenantId, table.scope, table.keyHash, table.windowStartedAt),
    validScope: check(
      "club_lookup_rate_limits_scope_check",
      sql`${table.scope} IN ('staff', 'ip')`,
    ),
    positiveCount: check(
      "club_lookup_rate_limits_count_check",
      sql`${table.count} > 0`,
    ),
  }),
);

export const insertMemberIdentifierSchema = createInsertSchema(
  memberIdentifiers,
).omit({ id: true, createdAt: true });
export const insertClubCheckInSchema = createInsertSchema(clubCheckIns).omit({
  id: true,
  checkedInAt: true,
});

export type MemberIdentifier = typeof memberIdentifiers.$inferSelect;
export type ClubCheckIn = typeof clubCheckIns.$inferSelect;