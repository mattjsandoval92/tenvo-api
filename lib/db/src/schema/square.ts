import {pgTable,uuid,text,integer,boolean,timestamp,jsonb,primaryKey,uniqueIndex,index,check,bigserial,bigint} from "drizzle-orm/pg-core";
import {sql} from "drizzle-orm";
import {members,tenants} from "./membership";

export const tenantSquareConnections=pgTable("tenant_square_connections",{
  tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
  environment:text("environment").notNull(),
  generation:integer("generation").notNull().default(0),
  status:text("status").notNull().default("disconnected"),
  merchantId:text("merchant_id"),merchantName:text("merchant_name"),applicationId:text("application_id"),
  accessCiphertext:text("access_ciphertext"),refreshCiphertext:text("refresh_ciphertext"),authorizedBy:uuid("authorized_by"),
  expiresAt:timestamp("expires_at",{withTimezone:true}),tokenIssuedAt:timestamp("token_issued_at",{withTimezone:true}),
  permissions:jsonb("permissions").notNull().default([]),locations:jsonb("locations").notNull().default([]),
  selectedLocationIds:jsonb("selected_location_ids").notNull().default([]),
  loyalty:jsonb("loyalty").notNull().default({status:"not_checked",programId:null,locationIds:[]}),
  lastCheckedAt:timestamp("last_checked_at",{withTimezone:true}),lastError:text("last_error"),
  updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[
  primaryKey({columns:[t.tenantId,t.environment]}),
  check("square_environment_check",sql`${t.environment} IN ('sandbox','production')`),
  uniqueIndex("square_active_merchant_environment").on(t.environment,t.merchantId).where(sql`${t.merchantId} IS NOT NULL AND ${t.status} <> 'disconnected'`),
]);
export const squareOAuthStates=pgTable("square_oauth_states",{
  stateHash:text("state_hash").primaryKey(),
  tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
  environment:text("environment").notNull(),ownerId:uuid("owner_id").notNull(),sessionHash:text("session_hash").notNull(),
  generation:integer("generation").notNull(),expiresAt:timestamp("expires_at",{withTimezone:true}).notNull(),
  consumedAt:timestamp("consumed_at",{withTimezone:true}),createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[check("square_state_environment_check",sql`${t.environment} IN ('sandbox','production')`),index("square_oauth_states_expiry").on(t.expiresAt)]);
export const squareWebhookEvents=pgTable("square_webhook_events",{
  id:bigserial("id",{mode:"bigint"}).primaryKey(),
  tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
  environment:text("environment").notNull(),
  merchantId:text("merchant_id").notNull(),
  eventId:text("event_id").notNull(),
  eventType:text("event_type").notNull(),
  eventCreatedAt:timestamp("event_created_at",{withTimezone:true}).notNull(),
  loyaltyAccountId:text("loyalty_account_id"),
  scope:text("scope").notNull(),
  receivedAt:timestamp("received_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[
  check("square_webhook_events_environment_check",sql`${t.environment} IN ('sandbox','production')`),
  check("square_webhook_events_scope_check",sql`${t.scope} IN ('account','program','tenant')`),
  uniqueIndex("square_webhook_events_environment_event_id").on(t.environment,t.eventId),
  index("square_webhook_events_tenant_cursor").on(t.tenantId,t.environment,t.id),
  index("square_webhook_events_account_cursor").on(t.tenantId,t.environment,t.loyaltyAccountId,t.id),
  index("square_webhook_events_merchant_cursor").on(t.tenantId,t.environment,t.merchantId,t.id),
  index("square_webhook_events_program_cursor").on(t.tenantId,t.environment,t.merchantId,t.id).where(sql`${t.scope} IN ('program','tenant')`),
]);
// Live Square Loyalty pilot: off by default; only listed members of the tenant may read their Square account.
export const squareLoyaltyPilots=pgTable("square_loyalty_pilots",{
  tenantId:uuid("tenant_id").primaryKey().references(()=>tenants.id,{onDelete:"cascade"}),
  enabled:boolean("enabled").notNull().default(false),
  updatedBy:uuid("updated_by"),
  updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
});
export const squareLoyaltyPilotMembers=pgTable("square_loyalty_pilot_members",{
  tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
  memberId:uuid("member_id").notNull().references(()=>members.id,{onDelete:"cascade"}),
  addedBy:uuid("added_by"),
  createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[primaryKey({columns:[t.tenantId,t.memberId]}),index("square_loyalty_pilot_members_member").on(t.memberId)]);
/*
 * In-app Square Loyalty enrollment for pilot testers. One durable operation per
 * restaurant, environment and member, bound to the connected merchant, its
 * loyalty program and the member's SMS-verified phone. `operation_id` is the
 * stable Square idempotency identity; it changes only when the binding changes.
 * `confirmed_at` records the member's in-app confirmation only; it is not
 * Square SMS or marketing consent.
 */
export const squareLoyaltyEnrollments=pgTable("square_loyalty_enrollments",{
  tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
  environment:text("environment").notNull(),
  memberId:uuid("member_id").notNull().references(()=>members.id,{onDelete:"cascade"}),
  merchantId:text("merchant_id").notNull(),
  programId:text("program_id").notNull(),
  phone:text("phone").notNull(),
  operationId:uuid("operation_id").notNull().defaultRandom(),
  state:text("state").notNull().default("searching"),
  loyaltyAccountId:text("loyalty_account_id"),
  createAttempts:integer("create_attempts").notNull().default(0),
  lastError:text("last_error"),
  confirmedAt:timestamp("confirmed_at",{withTimezone:true}).notNull().defaultNow(),
  createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
  updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
  completedAt:timestamp("completed_at",{withTimezone:true}),
},t=>[
  primaryKey({columns:[t.tenantId,t.environment,t.memberId]}),
  check("square_loyalty_enrollments_environment_check",sql`${t.environment} IN ('sandbox','production')`),
  check("square_loyalty_enrollments_state_check",sql`${t.state} IN ('searching','creating','linked','created','ambiguous','failed')`),
  check("square_loyalty_enrollments_account_check",sql`(${t.state} IN ('linked','created')) = (${t.loyaltyAccountId} IS NOT NULL)`),
  uniqueIndex("square_loyalty_enrollments_merchant_phone").on(t.environment,t.merchantId,t.phone),
  uniqueIndex("square_loyalty_enrollments_merchant_account").on(t.environment,t.merchantId,t.loyaltyAccountId).where(sql`${t.loyaltyAccountId} IS NOT NULL`),
  index("square_loyalty_enrollments_member").on(t.memberId),
]);
export type SquareConnectionRow=typeof tenantSquareConnections.$inferSelect;
/*
 * Last Square-confirmed Loyalty balance for one phone, shared by the member app
 * and the owner dashboard on every API instance. Keyed by environment,
 * restaurant, merchant, authorization generation, program and a keyed digest of
 * the verified phone, so a reconnect, another seller, program or phone never
 * reuses a row. `event_cursor` is the newest relevant webhook row id seen
 * before Square was read; a newer account/program/restaurant notification makes
 * the row out of date. Rows are a read cache, never a source of points.
 */
export const squareLoyaltySnapshots=pgTable("square_loyalty_snapshots",{
  environment:text("environment").notNull(),
  tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
  merchantId:text("merchant_id").notNull(),
  generation:integer("generation").notNull(),
  programId:text("program_id").notNull(),
  phoneDigest:text("phone_digest").notNull(),
  loyaltyAccountId:text("loyalty_account_id").notNull(),
  balance:integer("balance").notNull(),
  lifetimePoints:integer("lifetime_points"),
  expiringPointDeadlines:jsonb("expiring_point_deadlines").notNull().default(sql`'[]'::jsonb`),
  customerId:text("customer_id"),
  eventCursor:bigint("event_cursor",{mode:"bigint"}).notNull(),
  confirmedAt:timestamp("confirmed_at",{withTimezone:true}).notNull(),
  updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[
  primaryKey({name:"square_loyalty_snapshots_pk",columns:[t.environment,t.tenantId,t.merchantId,t.generation,t.programId,t.phoneDigest]}),
  check("square_loyalty_snapshots_environment_check",sql`${t.environment} IN ('sandbox','production')`),
  index("square_loyalty_snapshots_tenant").on(t.tenantId,t.environment),
]);
/*
 * Square rate-limit back-off shared by every API instance. Keyed by environment
 * and a one-way digest of the seller access token, so a new authorization never
 * inherits an old back-off.
 */
export const squareRateLimits=pgTable("square_rate_limits",{
  authorizationKey:text("authorization_key").primaryKey(),
  environment:text("environment").notNull(),
  until:timestamp("until",{withTimezone:true}).notNull(),
  updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[
  check("square_rate_limits_environment_check",sql`${t.environment} IN ('sandbox','production')`),
]);
