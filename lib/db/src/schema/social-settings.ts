import { integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tenants } from "./membership";

export type SocialProfile = {
  platform: "instagram" | "facebook" | "tiktok" | "youtube" | "x";
  url: string;
};

export type CuratedSocialPost = {
  id: string;
  imageUrl: string;
  postUrl: string;
  caption: string;
  altText: string;
  visible: boolean;
  instagramSource?: { appUserId: string; authorizedAt: string };
};

export type TenantSocialSettings = {
  showOnHome: boolean;
  showFollowButton: boolean;
  profiles: SocialProfile[];
  posts: CuratedSocialPost[];
  instagramFeedMode?: "selected" | "latest";
  instagramHiddenPostIds?: string[];
  instagramHiddenSources?: Record<string, { appUserId: string; authorizedAt: string }>;
  instagramProfileSource?: { appUserId: string; authorizedAt: string; url: string };
};

export const tenantSocialSettings = pgTable("tenant_social_settings", {
  tenantId: uuid("tenant_id").primaryKey().references(() => tenants.id, { onDelete: "cascade" }),
  settings: jsonb("settings").$type<TenantSocialSettings>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type InsertTenantSocialSettings = typeof tenantSocialSettings.$inferInsert;
export type TenantSocialSettingsRow = typeof tenantSocialSettings.$inferSelect;

export const tenantInstagramConnections = pgTable("tenant_instagram_connections", {
  tenantId: uuid("tenant_id").primaryKey().references(() => tenants.id, { onDelete: "cascade" }),
  instagramUserId: text("instagram_user_id"),
  instagramAppUserId: text("instagram_app_user_id"),
  authorizedAt: timestamp("authorized_at", { withTimezone: true }),
  username: text("username"),
  authorizedBy: uuid("authorized_by"),
  tokenCiphertext: text("token_ciphertext"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  tokenIssuedAt: timestamp("token_issued_at", { withTimezone: true }),
  status: text("status").notNull().default("disconnected"),
  generation: integer("generation").notNull().default(0),
  media: jsonb("media").$type<CuratedSocialPost[]>().notNull().default([]),
  lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const instagramOAuthStates = pgTable("instagram_oauth_states", {
  stateHash: text("state_hash").primaryKey(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  ownerId: uuid("owner_id").notNull(),
  sessionHash: text("session_hash").notNull(),
  generation: integer("generation").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const instagramPrivacyRequests = pgTable("instagram_privacy_requests", {
  requestHash: text("request_hash").primaryKey(),
  accountHash: text("account_hash").notNull(),
  kind: text("kind").notNull(),
  confirmationCode: text("confirmation_code").notNull().unique(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
  completedAt: timestamp("completed_at", { withTimezone: true }).notNull().defaultNow(),
});
