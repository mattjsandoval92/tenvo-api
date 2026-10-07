import { pgTable, uuid, text, boolean, date, timestamp } from "drizzle-orm/pg-core";
import { members, tenants } from "./membership";
export const memberSignupPreferences = pgTable("member_signup_preferences", {
 memberId: uuid("member_id").primaryKey().references(() => members.id, { onDelete: "cascade" }),
 tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
 email: text("email"), marketingSms: boolean("marketing_sms").notNull().default(false),
 marketingEmail: boolean("marketing_email").notNull().default(false), birthdayBurger: boolean("birthday_burger").notNull().default(false),
 birthday: date("birthday"), consentVersion: text("consent_version").notNull(),
 recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
});
