import {
  boolean,
  check,
  integer,
  jsonb,
  date,
  numeric,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  index,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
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
export const billingCadenceEnum = pgEnum("billing_cadence", [
  "monthly",
  "annual",
]);
export const membershipStatusEnum = pgEnum("membership_status", [
  "active",
  "past_due",
  "canceled",
  "expired",
]);
export const paymentSourceEnum = pgEnum("payment_source", [
  "stripe",
  "pos",
  "comp",
]);
export const redemptionSourceEnum = pgEnum("redemption_source", [
  "scan",
  "manual",
  "offline_sync",
]);

export type BrandTokenPrimitive = string | number | boolean | null;
export type BrandTokenValue =
  | BrandTokenPrimitive
  | BrandTokenValue[]
  | { [key: string]: BrandTokenValue };
export type BrandTokens = Record<string, BrandTokenValue>;
export type JsonObject = Record<string, unknown>;
export type PlanBenefit = {
  key: string;
  label: string;
  type?: string;
  quantity?: number;
  period?: string;
  windowCap?: number;
  windowPeriod?: string;
  value?: string | number | boolean;
};
export type EntitlementBalance = {
  remaining: number;
  windowRemaining?: number;
  windowStart?: string;
  windowEnd?: string;
};
export type EntitlementBalances = Record<string, EntitlementBalance>;
export type CampaignTriggerConfig = Record<string, unknown>;

export const tenants = pgTable(
  "tenants",
  {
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
    homeLayout: text("home_layout").notNull().default("hero_pass"),
    tabs: jsonb("tabs").$type<string[]>().notNull().default([]),
    posProvider: text("pos_provider").notNull().default("manual"),
    posConfig: jsonb("pos_config").$type<JsonObject>().notNull().default({}),
    stripeAccountId: text("stripe_account_id"),
    stripeOnboardingComplete: boolean("stripe_onboarding_complete").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    stripeAccountUnique: uniqueIndex("tenants_stripe_account_id_idx").on(
      table.stripeAccountId,
    ),
    validHomeLayout: check(
      "tenants_home_layout_check",
      sql`(
        ${table.homeLayout} IN ('hero_pass', 'catalog_first')
        OR (${table.slug} = 'a' AND ${table.homeLayout} = 'sunlit-welcome')
        OR (${table.slug} = 'b' AND ${table.homeLayout} = 'neon-catalog')
      )`,
    ),
  }),
);

export const locations = pgTable(
  "locations",
  {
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
  },
  (table) => ({
    tenantNameUnique: uniqueIndex("locations_tenant_name_idx").on(
      table.tenantId,
      table.name,
    ),
  }),
);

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
    birthday: date("birthday"),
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

export const memberAuthCodes = pgTable(
  "member_auth_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    codeHash: text("code_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantEmailCreated: index("member_auth_codes_tenant_email_created_idx").on(
      table.tenantId,
      table.email,
      table.createdAt,
    ),
  }),
);

export const memberSessions = pgTable(
  "member_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    memberId: uuid("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    deviceLabel: text("device_label"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => ({
    memberActiveSessions: index("member_sessions_member_idx").on(table.memberId),
  }),
);

/** Fixed-window counters for authentication abuse protection. */
export const authRateLimits = pgTable(
  "auth_rate_limits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (table) => ({
    scopeKeyWindow: uniqueIndex("auth_rate_limits_scope_key_window_idx").on(
      table.scope,
      table.key,
      table.windowStartedAt,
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

export const plans = pgTable(
  "plans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    priceCents: integer("price_cents").notNull(),
    billingCadence: billingCadenceEnum("billing_cadence").notNull(),
    benefits: jsonb("benefits").$type<PlanBenefit[]>().notNull().default([]),
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    stripePriceId: text("stripe_price_id"),
  },
  (table) => ({
    tenantNameUnique: uniqueIndex("plans_tenant_name_idx").on(
      table.tenantId,
      table.name,
    ),
    tenantSortOrder: index("plans_tenant_sort_order_idx").on(
      table.tenantId,
      table.sortOrder,
    ),
  }),
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    memberId: uuid("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    status: membershipStatusEnum("status").notNull().default("active"),
    paymentSource: paymentSourceEnum("payment_source").notNull(),
    externalSubscriptionId: text("external_subscription_id"),
    stripeEventCreatedAt: timestamp("stripe_event_created_at", { withTimezone: true }),
    currentPeriodStart: timestamp("current_period_start", {
      withTimezone: true,
    }).notNull(),
    currentPeriodEnd: timestamp("current_period_end", {
      withTimezone: true,
    }).notNull(),
    nextBillingDate: timestamp("next_billing_date", { withTimezone: true }),
    canceledAt: timestamp("canceled_at", { withTimezone: true }),
    consecutivePeriods: integer("consecutive_periods").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantStatus: index("memberships_tenant_status_idx").on(
      table.tenantId,
      table.status,
    ),
    tenantMember: index("memberships_tenant_member_idx").on(
      table.tenantId,
      table.memberId,
    ),
    tenantPlan: index("memberships_tenant_plan_idx").on(table.tenantId, table.planId),
    externalSubscriptionUnique: uniqueIndex(
      "memberships_external_subscription_id_idx",
    ).on(table.externalSubscriptionId),
  }),
);

export const webhookEvents = pgTable("webhook_events", {
  id: text("id").primaryKey(),
  stripeAccountId: text("stripe_account_id"),
  type: text("type").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const entitlements = pgTable(
  "entitlements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    balances: jsonb("balances").$type<EntitlementBalances>().notNull().default({}),
    version: integer("version").notNull().default(0),
  },
  (table) => ({
    tenantMembershipPeriodUnique: uniqueIndex(
      "entitlements_tenant_membership_period_idx",
    ).on(
      table.tenantId,
      table.membershipId,
      table.periodStart,
      table.periodEnd,
    ),
  }),
);

export const redemptions = pgTable(
  "redemptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    memberId: uuid("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "cascade" }),
    benefitKey: text("benefit_key").notNull(),
    quantity: integer("quantity").notNull(),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }).notNull().defaultNow(),
    staffUserId: uuid("staff_user_id").references(() => staffUsers.id, {
      onDelete: "set null",
    }),
    deviceLabel: text("device_label"),
    idempotencyKey: text("idempotency_key").notNull(),
    note: text("note"),
    source: redemptionSourceEnum("source").notNull(),
  },
  (table) => ({
    tenantIdempotencyKeyUnique: uniqueIndex(
      "redemptions_tenant_idempotency_key_idx",
    ).on(table.tenantId, table.idempotencyKey),
    tenantMembership: index("redemptions_tenant_membership_idx").on(
      table.tenantId,
      table.membershipId,
    ),
    tenantMember: index("redemptions_tenant_member_idx").on(
      table.tenantId,
      table.memberId,
    ),
    tenantLocation: index("redemptions_tenant_location_idx").on(
      table.tenantId,
      table.locationId,
    ),
    tenantRedeemedAt: index("redemptions_tenant_redeemed_at_idx").on(
      table.tenantId,
      table.redeemedAt,
    ),
  }),
);

export const passes = pgTable(
  "passes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    memberId: uuid("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    publicId: text("public_id").notNull(),
    pin: text("pin").notNull(),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }),
  },
  (table) => ({
    tenantPublicIdUnique: uniqueIndex("passes_tenant_public_id_idx").on(
      table.tenantId,
      table.publicId,
    ),
    tenantPinUnique: uniqueIndex("passes_tenant_pin_idx").on(
      table.tenantId,
      table.pin,
    ),
    tenantMember: index("passes_tenant_member_idx").on(
      table.tenantId,
      table.memberId,
    ),
  }),
);

export const memberDevices = pgTable("member_devices", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  memberId: uuid("member_id").notNull().references(() => members.id, { onDelete: "cascade" }),
  expoPushToken: text("expo_push_token").notNull().unique(),
  platform: text("platform").notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
}, (table) => ({
  tenantMember: index("member_devices_tenant_member_idx").on(table.tenantId, table.memberId),
}));

export const campaigns = pgTable("campaigns", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  triggerType: text("trigger_type").notNull(),
  triggerConfig: jsonb("trigger_config").$type<CampaignTriggerConfig>().notNull().default({}),
  title: text("title").notNull(),
  body: text("body").notNull(),
  deepLink: text("deep_link").notNull(),
  grantBenefit: jsonb("grant_benefit").$type<JsonObject>(),
  cooldownDays: integer("cooldown_days").notNull().default(0),
  quietHours: jsonb("quiet_hours").$type<JsonObject>().notNull().default({ start: 21, end: 9 }),
  channels: jsonb("channels").$type<string[]>().notNull().default(["push"]),
  active: boolean("active").notNull().default(false),
}, (table) => ({
  tenantActiveTrigger: index("campaigns_tenant_active_trigger_idx").on(table.tenantId, table.active, table.triggerType),
  validTrigger: check("campaigns_trigger_type_check", sql`${table.triggerType} IN ('signup','visit_count','birthday','days_inactive','period_start','location_visit','manual')`),
  validCooldown: check("campaigns_cooldown_days_check", sql`${table.cooldownDays} >= 0`),
}));

export const campaignSends = pgTable("campaign_sends", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  memberId: uuid("member_id").notNull().references(() => members.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  triggerWindow: text("trigger_window").notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  openedAt: timestamp("opened_at", { withTimezone: true }),
  resultingRedemptionId: uuid("resulting_redemption_id").references(() => redemptions.id, { onDelete: "set null" }),
}, (table) => ({
  hourlyUnique: uniqueIndex("campaign_sends_campaign_member_channel_window_idx").on(table.campaignId, table.memberId, table.channel, table.triggerWindow),
  tenantCampaignSent: index("campaign_sends_tenant_campaign_sent_idx").on(table.tenantId, table.campaignId, table.sentAt),
}));

export const catalogItems = pgTable(
  "catalog_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    category: text("category").notNull().default("general"),
    description: text("description"),
    priceCents: integer("price_cents").notNull().default(0),
    imageUrl: text("image_url"),
    attributes: jsonb("attributes").$type<JsonObject>().notNull().default({}),
    featured: boolean("featured").notNull().default(false),
    status: text("status").notNull().default("active"),
    sortOrder: integer("sort_order").notNull().default(0),
    availableAtLocationIds: jsonb("available_at_location_ids")
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantStatusOrder: index("catalog_items_tenant_status_order_idx").on(
      table.tenantId,
      table.status,
      table.sortOrder,
    ),
  }),
);

export const events = pgTable(
  "events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    locationId: uuid("location_id").references(() => locations.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    description: text("description"),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    heroImageUrl: text("hero_image_url"),
    featured: boolean("featured").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantStart: index("events_tenant_start_idx").on(table.tenantId, table.startAt),
  }),
);

export const adminAuditLogs = pgTable(
  "admin_audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    staffUserId: uuid("staff_user_id").references(() => staffUsers.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    reason: text("reason"),
    details: jsonb("details").$type<JsonObject>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tenantEntityCreated: index("admin_audit_logs_tenant_entity_created_idx").on(
      table.tenantId,
      table.entityType,
      table.entityId,
      table.createdAt,
    ),
  }),
);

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
export const createCatalogItemRequestSchema = createInsertSchema(catalogItems).omit({
  id: true,
  tenantId: true,
  createdAt: true,
  updatedAt: true,
});
export const updateCatalogItemRequestSchema = createCatalogItemRequestSchema.partial();
export const createEventRequestSchema = createInsertSchema(events).omit({
  id: true,
  tenantId: true,
  createdAt: true,
  updatedAt: true,
});
export const updateEventRequestSchema = createEventRequestSchema.partial();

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
export type MemberAuthCode = typeof memberAuthCodes.$inferSelect;
export type MemberSession = typeof memberSessions.$inferSelect;
export type StaffUser = typeof staffUsers.$inferSelect;
export type Plan = typeof plans.$inferSelect;
export type Membership = typeof memberships.$inferSelect;
export type WebhookEvent = typeof webhookEvents.$inferSelect;
export type Entitlement = typeof entitlements.$inferSelect;
export type Redemption = typeof redemptions.$inferSelect;
export type Pass = typeof passes.$inferSelect;
export type AdminAuditLog = typeof adminAuditLogs.$inferSelect;
export type MemberDevice = typeof memberDevices.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type CampaignSend = typeof campaignSends.$inferSelect;