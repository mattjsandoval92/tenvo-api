import {pgTable,uuid,text,integer,boolean,timestamp,jsonb,primaryKey,uniqueIndex,index,check,bigserial} from "drizzle-orm/pg-core";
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
export type SquareConnectionRow=typeof tenantSquareConnections.$inferSelect;
