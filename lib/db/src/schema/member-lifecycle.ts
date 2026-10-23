import { sql } from "drizzle-orm";
import { pgTable, uuid, text, timestamp, boolean, unique, index, check, foreignKey } from "drizzle-orm/pg-core";
import { tenants, members } from "./membership";
// Keep runtime-created lifecycle tables in the deployment schema: never treat them as removed.
export const memberDeletionRequests = pgTable("member_deletion_requests", {
 id:uuid("id").primaryKey().defaultRandom(),tenantId:uuid("tenant_id").notNull(),
 memberId:uuid("member_id").unique("member_deletion_requests_member_id_key"),memberDigest:text("member_digest").notNull(),
 mode:text("mode").notNull(),status:text("status").notNull(),scheduledFor:timestamp("scheduled_for",{withTimezone:true}).notNull().defaultNow(),
 createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),completedAt:timestamp("completed_at",{withTimezone:true}),
 nextAttemptAt:timestamp("next_attempt_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[
 foreignKey({columns:[t.tenantId],foreignColumns:[tenants.id],name:"member_deletion_requests_tenant_id_fkey"}).onDelete("cascade"),
 foreignKey({columns:[t.memberId],foreignColumns:[members.id],name:"member_deletion_requests_member_id_fkey"}).onDelete("set null"),
 check("member_deletion_requests_mode_check",sql`${t.mode} IN ('period_end','immediate')`),
 check("member_deletion_requests_status_check",sql`${t.status} IN ('preparing','scheduled','completed')`),
 index("member_deletion_due_idx").on(t.nextAttemptAt).where(sql`${t.status} <> 'completed'`),
]);
export const memberReviewLogins=pgTable("member_review_logins",{
 id:uuid("id").primaryKey().defaultRandom(),tenantId:uuid("tenant_id").notNull(),memberId:uuid("member_id").notNull(),
 username:text("username").notNull(),passwordHash:text("password_hash").notNull(),active:boolean("active").notNull().default(true),
 expiresAt:timestamp("expires_at",{withTimezone:true}).notNull(),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[
 foreignKey({columns:[t.tenantId],foreignColumns:[tenants.id],name:"member_review_logins_tenant_id_fkey"}).onDelete("cascade"),
 foreignKey({columns:[t.memberId],foreignColumns:[members.id],name:"member_review_logins_member_id_fkey"}).onDelete("cascade"),
 unique("member_review_logins_tenant_id_username_key").on(t.tenantId,t.username),unique("member_review_logins_tenant_id_member_id_key").on(t.tenantId,t.memberId),
 check("member_review_logins_username_check",sql`length(${t.username}) BETWEEN 3 AND 128`),
]);
