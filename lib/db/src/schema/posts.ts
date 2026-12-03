// Owner-written updates shown in a business's app. Available to every business.
import {pgTable,uuid,text,timestamp,index,check} from "drizzle-orm/pg-core";
import {sql} from "drizzle-orm";
import {staffUsers,tenants} from "./membership";

export const tenantPosts=pgTable("tenant_posts",{
  id:uuid("id").defaultRandom().primaryKey(),
  tenantId:uuid("tenant_id").notNull().references(()=>tenants.id,{onDelete:"cascade"}),
  title:text("title").notNull(),
  body:text("body").notNull(),
  imageUrl:text("image_url"),
  linkUrl:text("link_url"),
  status:text("status").notNull().default("draft"),
  publishedAt:timestamp("published_at",{withTimezone:true}),
  createdBy:uuid("created_by").references(()=>staffUsers.id,{onDelete:"set null"}),
  createdAt:timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
  updatedAt:timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
},t=>[
  check("tenant_posts_status_check",sql`${t.status} IN ('draft','published')`),
  // A published post always has the time it went out.
  check("tenant_posts_published_check",sql`${t.status} <> 'published' OR ${t.publishedAt} IS NOT NULL`),
  index("tenant_posts_feed").on(t.tenantId,t.status,t.publishedAt),
]);
export type TenantPost=typeof tenantPosts.$inferSelect;
