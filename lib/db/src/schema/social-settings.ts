import { jsonb, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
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
};

export type TenantSocialSettings = {
  showOnHome: boolean;
  showFollowButton: boolean;
  profiles: SocialProfile[];
  posts: CuratedSocialPost[];
};

export const tenantSocialSettings = pgTable("tenant_social_settings", {
  tenantId: uuid("tenant_id").primaryKey().references(() => tenants.id, { onDelete: "cascade" }),
  settings: jsonb("settings").$type<TenantSocialSettings>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type InsertTenantSocialSettings = typeof tenantSocialSettings.$inferInsert;
export type TenantSocialSettingsRow = typeof tenantSocialSettings.$inferSelect;
