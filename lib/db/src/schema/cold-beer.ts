// Cold Beer Tracker tables. Every table carries tenant_id and uses (tenant_id, id) keys so a row can
// never reference another business's records. Mirrored by migrations/20261203_cold_beer_tracker.sql.
import {pgTable,uuid,text,integer,boolean,timestamp,jsonb,doublePrecision,bigint,primaryKey,foreignKey,unique,index,check} from "drizzle-orm/pg-core";
import {sql} from "drizzle-orm";
import {members,staffUsers,tenants} from "./membership";

export const cbtBusinesses=pgTable("cbt_businesses",{
  tenantId:uuid("tenant_id").primaryKey().references(()=>tenants.id,{onDelete:"cascade"}),
  website:text("website").notNull().default("https://wewantcoldbeer.com"),
  // true = test records only. A live business is enrolled with synthetic = false.
  synthetic:boolean("synthetic").notNull().default(true),
});
export const cbtBars=pgTable("cbt_bars",{
  id:uuid("id").notNull().defaultRandom(),
  tenantId:uuid("tenant_id").notNull().references(()=>cbtBusinesses.tenantId,{onDelete:"cascade"}),
  name:text("name").notNull(),city:text("city").notNull().default(""),address:text("address").notNull().default(""),
  lat:doublePrecision("lat"),lng:doublePrecision("lng"),
  verification:text("verification").notNull().default("unverified"),
  sourceKey:text("source_key").notNull(),
  // When the bar was added, for the "New" badge. No default on purpose: bars that predate this column stay null (not new).
  createdAt:timestamp("created_at",{withTimezone:true}),
},t=>[
  primaryKey({columns:[t.tenantId,t.id]}),
  unique("cbt_bars_tenant_id_source_key_key").on(t.tenantId,t.sourceKey),
  check("cbt_bars_verification_check",sql`${t.verification} IN ('unverified','verified','disputed')`),
  check("cbt_bars_check",sql`(${t.lat} IS NULL AND ${t.lng} IS NULL) OR (${t.lat} BETWEEN -90 AND 90 AND ${t.lng} BETWEEN -180 AND 180)`),
]);
export const cbtReadings=pgTable("cbt_readings",{
  id:uuid("id").notNull().defaultRandom(),tenantId:uuid("tenant_id").notNull(),barId:uuid("bar_id").notNull(),
  sourceKey:text("source_key").notNull(),source:text("source").notNull(),
  temperature:doublePrecision("temperature").notNull(),unit:text("unit"),
  measuredAt:timestamp("measured_at",{withTimezone:true}),
},t=>[
  primaryKey({columns:[t.tenantId,t.id]}),
  unique("cbt_readings_tenant_id_source_key_key").on(t.tenantId,t.sourceKey),
  check("cbt_readings_unit_check",sql`${t.unit} IN ('C','F')`),
  foreignKey({name:"cbt_readings_tenant_id_bar_id_fkey",columns:[t.tenantId,t.barId],foreignColumns:[cbtBars.tenantId,cbtBars.id]}).onDelete("cascade"),
  index("cbt_readings_latest").on(t.tenantId,t.barId,t.measuredAt),
]);
export const cbtPartners=pgTable("cbt_partners",{
  tenantId:uuid("tenant_id").notNull(),barId:uuid("bar_id").notNull(),enrolled:boolean("enrolled").notNull().default(true),
},t=>[
  primaryKey({columns:[t.tenantId,t.barId]}),
  foreignKey({name:"cbt_partners_tenant_id_bar_id_fkey",columns:[t.tenantId,t.barId],foreignColumns:[cbtBars.tenantId,cbtBars.id]}),
]);
export const cbtLocations=pgTable("cbt_locations",{
  id:uuid("id").notNull().defaultRandom(),tenantId:uuid("tenant_id").notNull(),barId:uuid("bar_id").notNull(),
  name:text("name").notNull(),active:boolean("active").notNull().default(true),
},t=>[
  primaryKey({columns:[t.tenantId,t.id]}),
  foreignKey({name:"cbt_locations_tenant_id_bar_id_fkey",columns:[t.tenantId,t.barId],foreignColumns:[cbtPartners.tenantId,cbtPartners.barId]}),
]);
export const cbtAssignments=pgTable("cbt_assignments",{
  tenantId:uuid("tenant_id").notNull(),
  staffId:uuid("staff_id").notNull().references(()=>staffUsers.id,{onDelete:"cascade"}),
  locationId:uuid("location_id").notNull(),
},t=>[
  primaryKey({columns:[t.tenantId,t.staffId,t.locationId]}),
  foreignKey({name:"cbt_assignments_tenant_id_location_id_fkey",columns:[t.tenantId,t.locationId],foreignColumns:[cbtLocations.tenantId,cbtLocations.id]}).onDelete("cascade"),
]);
export const cbtOffers=pgTable("cbt_offers",{
  id:uuid("id").notNull().defaultRandom(),
  tenantId:uuid("tenant_id").notNull().references(()=>cbtBusinesses.tenantId),
  name:text("name").notNull(),config:jsonb("config").notNull(),
  status:text("status").notNull().default("draft"),version:integer("version").notNull().default(1),
},t=>[
  primaryKey({columns:[t.tenantId,t.id]}),
  // Only draft and test offers exist until commercial rules are decided.
  check("cbt_offers_status_check",sql`${t.status} IN ('draft','test')`),
]);
export const cbtRedemptions=pgTable("cbt_redemptions",{
  id:uuid("id").notNull().defaultRandom(),tenantId:uuid("tenant_id").notNull(),offerId:uuid("offer_id").notNull(),
  memberId:uuid("member_id").notNull().references(()=>members.id),locationId:uuid("location_id").notNull(),
  staffId:uuid("staff_id").notNull().references(()=>staffUsers.id),
  requestKey:uuid("request_key").notNull(),periodKey:text("period_key").notNull(),
  redeemedAt:timestamp("redeemed_at",{withTimezone:true}).notNull(),balance:jsonb("balance").notNull(),
},t=>[
  primaryKey({columns:[t.tenantId,t.id]}),
  unique("cbt_redemptions_tenant_id_request_key_key").on(t.tenantId,t.requestKey),
  foreignKey({name:"cbt_redemptions_tenant_id_offer_id_fkey",columns:[t.tenantId,t.offerId],foreignColumns:[cbtOffers.tenantId,cbtOffers.id]}),
  foreignKey({name:"cbt_redemptions_tenant_id_location_id_fkey",columns:[t.tenantId,t.locationId],foreignColumns:[cbtLocations.tenantId,cbtLocations.id]}),
  index("cbt_redemption_caps").on(t.tenantId,t.offerId,t.memberId,t.periodKey),
]);
export const cbtPosts=pgTable("cbt_posts",{
  id:uuid("id").notNull().defaultRandom(),
  tenantId:uuid("tenant_id").notNull().references(()=>cbtBusinesses.tenantId),
  authorId:uuid("author_id").notNull().references(()=>members.id),
  parentId:uuid("parent_id"),topic:text("topic").notNull(),body:text("body").notNull(),
  status:text("status").notNull().default("visible"),
  createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
  updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[
  primaryKey({columns:[t.tenantId,t.id]}),
  check("cbt_posts_status_check",sql`${t.status} IN ('visible','hidden','removed','deleted')`),
  foreignKey({name:"cbt_posts_tenant_id_parent_id_fkey",columns:[t.tenantId,t.parentId],foreignColumns:[t.tenantId,t.id]}),
  index("cbt_feed").on(t.tenantId,t.createdAt,t.id),
]);
export const cbtMemberControls=pgTable("cbt_member_controls",{
  tenantId:uuid("tenant_id").notNull().references(()=>cbtBusinesses.tenantId),
  memberId:uuid("member_id").notNull().references(()=>members.id),
  moderator:boolean("moderator").notNull().default(false),
  suspendedUntil:timestamp("suspended_until",{withTimezone:true}),
},t=>[primaryKey({columns:[t.tenantId,t.memberId]})]);
export const cbtBlocks=pgTable("cbt_blocks",{
  tenantId:uuid("tenant_id").notNull(),
  memberId:uuid("member_id").notNull().references(()=>members.id),
  authorId:uuid("author_id").notNull().references(()=>members.id),
},t=>[
  primaryKey({columns:[t.tenantId,t.memberId,t.authorId]}),
  check("cbt_blocks_check",sql`${t.memberId} <> ${t.authorId}`),
]);
export const cbtReactions=pgTable("cbt_reactions",{
  tenantId:uuid("tenant_id").notNull(),postId:uuid("post_id").notNull(),
  memberId:uuid("member_id").notNull().references(()=>members.id),reaction:text("reaction").notNull(),
},t=>[
  primaryKey({columns:[t.tenantId,t.postId,t.memberId]}),
  foreignKey({name:"cbt_reactions_tenant_id_post_id_fkey",columns:[t.tenantId,t.postId],foreignColumns:[cbtPosts.tenantId,cbtPosts.id]}),
]);
export const cbtReports=pgTable("cbt_reports",{
  id:uuid("id").notNull().defaultRandom(),tenantId:uuid("tenant_id").notNull(),postId:uuid("post_id").notNull(),
  memberId:uuid("member_id").notNull().references(()=>members.id),reason:text("reason").notNull(),
  status:text("status").notNull().default("open"),
  createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[
  primaryKey({columns:[t.tenantId,t.id]}),
  unique("cbt_reports_tenant_id_post_id_member_id_key").on(t.tenantId,t.postId,t.memberId),
  check("cbt_reports_status_check",sql`${t.status} IN ('open','resolved')`),
  foreignKey({name:"cbt_reports_tenant_id_post_id_fkey",columns:[t.tenantId,t.postId],foreignColumns:[cbtPosts.tenantId,cbtPosts.id]}),
]);
export const cbtAudit=pgTable("cbt_audit",{
  id:bigint("id",{mode:"number"}).primaryKey().generatedAlwaysAsIdentity(),
  tenantId:uuid("tenant_id").notNull(),actorId:uuid("actor_id").notNull(),
  action:text("action").notNull(),entityId:text("entity_id"),
  details:jsonb("details").notNull().default({}),
  createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[index("cbt_audit_tenant").on(t.tenantId,t.id)]);
// Bars spreadsheet uploads wait here until an owner reviews and approves them; nothing changes in the directory before that.
export const cbtCsvUploads=pgTable("cbt_csv_uploads",{
  id:uuid("id").primaryKey().defaultRandom(),
  tenantId:uuid("tenant_id").notNull().references(()=>cbtBusinesses.tenantId,{onDelete:"cascade"}),
  fileName:text("file_name").notNull().default(""),csv:text("csv").notNull(),
  options:jsonb("options").notNull().default({}),summary:jsonb("summary").notNull().default({}),
  status:text("status").notNull().default("pending"),
  uploadedBy:uuid("uploaded_by"),uploadedByName:text("uploaded_by_name").notNull().default(""),
  uploadedAt:timestamp("uploaded_at",{withTimezone:true}).notNull().defaultNow(),
  decidedBy:uuid("decided_by"),decidedByName:text("decided_by_name"),decidedAt:timestamp("decided_at",{withTimezone:true}),
  result:jsonb("result"),
},t=>[index("cbt_csv_uploads_tenant").on(t.tenantId,t.status,t.uploadedAt),
  check("cbt_csv_uploads_status_check",sql`${t.status} IN ('pending','approved','discarded')`)]);
export const cbtRateLimits=pgTable("cbt_rate_limits",{
  tenantId:uuid("tenant_id").notNull(),actorId:uuid("actor_id").notNull(),bucket:text("bucket").notNull(),
  windowKey:bigint("window_key",{mode:"number"}).notNull(),count:integer("count").notNull().default(1),
},t=>[primaryKey({columns:[t.tenantId,t.actorId,t.bucket,t.windowKey]})]);
export const cbtStores=pgTable("cbt_stores",{
  tenantId:uuid("tenant_id").primaryKey().references(()=>cbtBusinesses.tenantId),
  website:text("website").notNull().default("wewantcoldbeer.com"),domain:text("domain"),
  status:text("status").notNull().default("disconnected"),generation:integer("generation").notNull().default(0),
  displayedProducts:jsonb("displayed_products").notNull().default([]),
},t=>[
  check("cbt_stores_status_check",sql`${t.status} IN ('disconnected','mock_connected','revoked')`),
  check("cbt_stores_domain_check",sql`${t.domain} IS NULL OR ${t.domain} ~ '^[a-z0-9][a-z0-9-]*[.]myshopify[.]com$'`),
]);
export const cbtCarts=pgTable("cbt_carts",{
  id:uuid("id").notNull().defaultRandom(),
  tenantId:uuid("tenant_id").notNull().references(()=>cbtStores.tenantId),
  memberId:uuid("member_id").notNull().references(()=>members.id),
  generation:integer("generation").notNull(),providerId:text("provider_id").notNull(),
  checkoutUrl:text("checkout_url").notNull(),lines:jsonb("lines").notNull(),
},t=>[primaryKey({columns:[t.tenantId,t.id]})]);
// One video per bar (uploading a new one replaces it). url/posterUrl are media URLs issued by /admin/media.
// Mirrored by migrations/20261206_cbt_bar_videos.sql.
export const cbtBarVideos=pgTable("cbt_bar_videos",{
  tenantId:uuid("tenant_id").notNull(),barId:uuid("bar_id").notNull(),
  url:text("url").notNull(),posterUrl:text("poster_url"),durationSeconds:doublePrecision("duration_seconds"),
  updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
  updatedBy:uuid("updated_by").references(()=>staffUsers.id,{onDelete:"set null"}),
},t=>[
  primaryKey({columns:[t.tenantId,t.barId]}),
  foreignKey({name:"cbt_bar_videos_tenant_id_bar_id_fkey",columns:[t.tenantId,t.barId],foreignColumns:[cbtBars.tenantId,cbtBars.id]}).onDelete("cascade"),
  check("cbt_bar_videos_duration_check",sql`${t.durationSeconds} IS NULL OR ${t.durationSeconds} > 0`),
]);
