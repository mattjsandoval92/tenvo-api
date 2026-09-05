import {
  boolean,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

export const tenantStatusEnum = pgEnum("tenant_status", [
  "active",
  "paused",
  "archived",
]);
export const locationKindEnum = pgEnum("location_kind", ["fixed", "mobile"]);
export const staffRoleEnum = pgEnum("staff_role", [
  "platform_admin",
  "owner",
  "manager",
  "staff",
]);

export type BrandTokenPrimitive = string | number | boolean | null;
export type BrandTokenValue =
  | BrandTokenPrimitive
  | BrandTokenValue[]
  | { [key: string]: BrandTokenValue };
export type BrandTokens = Record<string, BrandTokenValue>;
export type JsonObject = Record<string, unknown>;

export const tenants = pgTable("tenants", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  status: tenantStatusEnum("status").notNull().default("active"),
  timezone: text("timezone").notNull().default("UTC"),
  supportEmail: text("support_email"),
  brandTokens: jsonb("brand_tokens").$type<BrandTokens>().notNull().default({}),
  draftTokens: jsonb("draft_tokens").$type<BrandTokens>().notNull().default({}),
  configVersion: integer("config_version").notNull().default(1),
  vocabulary: jsonb("vocabulary").$type<JsonObject>().notNull().default({}),
  features: jsonb("features").$type<JsonObject>().notNull().default({}),
  homeLayout: text("home_layout").notNull().default("default"),
  tabs: jsonb("tabs").$type<string[]>().notNull().default([]),
  posProvider: text("pos_provider").notNull().default("manual"),
  posConfig: jsonb("pos_config").$type<JsonObject>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const locations = pgTable("locations", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  kind: locationKindEnum("kind").notNull(),
  address: text("address"),
  lat: real("lat"),
  lng: real("lng"),
  timezone: text("timezone").notNull().default("UTC"),
  active: boolean("active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const locationSchedule = pgTable("location_schedule", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  locationId: uuid("location_id")
    .notNull()
    .references(() => locations.id, { onDelete: "cascade" }),
  weekday: integer("weekday").notNull(),
  venueName: text("venue_name").notNull(),
  address: text("address"),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  active: boolean("active").notNull().default(true),
});

export const members = pgTable(
  "members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    email: text("email").notNull(),
    phone: text("phone"),
    memberSince: timestamp("member_since", { withTimezone: true }),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantEmailUnique: uniqueIndex("members_tenant_email_idx").on(
      table.tenantId,
      table.email,
    ),
  }),
);

export const staffUsers = pgTable("staff_users", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").references(() => tenants.id, {
    onDelete: "cascade",
  }),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash"),
  name: text("name").notNull(),
  role: staffRoleEnum("role").notNull(),
  permissions: jsonb("permissions").$type<JsonObject>().notNull().default({}),
  pinHash: text("pin_hash"),
  active: boolean("active").notNull().default(true),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
});

export const createTenantRequestSchema = createInsertSchema(tenants).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export const updateTenantRequestSchema = createTenantRequestSchema.partial();

export const createLocationRequestSchema = createInsertSchema(locations).omit({
  id: true,
});
export const updateLocationRequestSchema = createLocationRequestSchema.partial();

export const createLocationScheduleRequestSchema = createInsertSchema(
  locationSchedule,
).omit({ id: true });
export const updateLocationScheduleRequestSchema =
  createLocationScheduleRequestSchema.partial();

export const createMemberRequestSchema = createInsertSchema(members).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export const updateMemberRequestSchema = createMemberRequestSchema.partial();

export const createStaffUserRequestSchema = createInsertSchema(staffUsers).omit({
  id: true,
  lastLoginAt: true,
});
export const updateStaffUserRequestSchema =
  createStaffUserRequestSchema.partial();

export type Tenant = typeof tenants.$inferSelect;
export type Location = typeof locations.$inferSelect;
export type LocationSchedule = typeof locationSchedule.$inferSelect;
export type Member = typeof members.$inferSelect;
export type StaffUser = typeof staffUsers.$inferSelect;