import { pgTable, uuid, text, timestamp, unique, primaryKey } from "drizzle-orm/pg-core";
import { tenants, members } from "./membership";
export const memberCardUnlocks = pgTable("member_card_unlocks", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, {onDelete:"cascade"}),
  memberId: uuid("member_id").notNull().references(() => members.id, {onDelete:"cascade"}),
  themeId: text("theme_id").notNull(),
  sourceKey: text("source_key").notNull(),
  earnedAt: timestamp("earned_at", {withTimezone:true}).notNull().defaultNow(),
  revealedAt: timestamp("revealed_at", {withTimezone:true}),
}, t => [unique("member_card_unlocks_tenant_id_member_id_theme_id_key").on(t.tenantId,t.memberId,t.themeId)]);
export const memberCardPreferences = pgTable("member_card_preferences", {
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, {onDelete:"cascade"}),
  memberId: uuid("member_id").notNull().references(() => members.id, {onDelete:"cascade"}),
  selectedTheme: text("selected_theme").notNull().default("gold"),
  updatedAt: timestamp("updated_at", {withTimezone:true}).notNull().defaultNow(),
}, t => [primaryKey({columns:[t.tenantId,t.memberId]})]);
