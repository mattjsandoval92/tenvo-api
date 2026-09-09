import { Router, type IRouter, type Response } from "express";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  catalogItems,
  createCatalogItemRequestSchema,
  createEventRequestSchema,
  events,
  locations,
  updateCatalogItemRequestSchema,
  updateEventRequestSchema,
} from "@workspace/db/schema";
import { requireStaff } from "../middlewares/auth";
import { resolveTenant } from "../server/tenant-resolution";
import type { TenantRequest } from "../server/request-context";

const router: IRouter = Router();

function invalid(res: Response, details: unknown): void {
  res.status(400).json({
    error: "INVALID_REQUEST",
    message: "The request body is invalid.",
    details,
  });
}

function routeId(value: string | string[] | undefined): string {
  return typeof value === "string" ? value : "";
}

async function locationBelongsToTenant(
  tenantId: string,
  locationId: string | null | undefined,
): Promise<boolean> {
  if (!locationId) return true;
  return Boolean(await db.query.locations.findFirst({
    columns: { id: true },
    where: and(eq(locations.id, locationId), eq(locations.tenantId, tenantId)),
  }));
}

router.get("/catalog", resolveTenant, async (req: TenantRequest, res) => {
  const items = await db.query.catalogItems.findMany({
    where: and(
      eq(catalogItems.tenantId, req.tenant!.id),
      eq(catalogItems.status, "active"),
    ),
    orderBy: [asc(catalogItems.sortOrder), asc(catalogItems.name)],
  });
  res.json({ items });
});

router.get("/events", resolveTenant, async (req: TenantRequest, res) => {
  const rows = await db.query.events.findMany({
    where: eq(events.tenantId, req.tenant!.id),
    orderBy: [asc(events.startAt)],
  });
  res.json({ events: rows });
});

router.get("/admin/catalog", requireStaff("manager"), async (req: TenantRequest, res) => {
  const items = await db.query.catalogItems.findMany({
    where: eq(catalogItems.tenantId, req.tenantId!),
    orderBy: [asc(catalogItems.sortOrder), asc(catalogItems.name)],
  });
  res.json({ items });
});

router.post("/admin/catalog", requireStaff("manager"), async (req: TenantRequest, res) => {
  const parsed = createCatalogItemRequestSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  const [item] = await db.insert(catalogItems).values({
    ...parsed.data,
    tenantId: req.tenantId!,
  }).returning();
  res.status(201).json({ item });
});

router.patch("/admin/catalog/:id", requireStaff("manager"), async (req: TenantRequest, res) => {
  const parsed = updateCatalogItemRequestSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  const [item] = await db.update(catalogItems).set({
    ...parsed.data,
    updatedAt: new Date(),
  }).where(and(
    eq(catalogItems.id, routeId(req.params.id)),
    eq(catalogItems.tenantId, req.tenantId!),
  )).returning();
  if (!item) {
    res.status(404).json({ error: "CATALOG_ITEM_NOT_FOUND", message: "Catalog item not found." });
    return;
  }
  res.json({ item });
});

router.delete("/admin/catalog/:id", requireStaff("manager"), async (req: TenantRequest, res) => {
  const [item] = await db.update(catalogItems).set({
    status: "archived",
    updatedAt: new Date(),
  }).where(and(
    eq(catalogItems.id, routeId(req.params.id)),
    eq(catalogItems.tenantId, req.tenantId!),
  )).returning({ id: catalogItems.id });
  if (!item) {
    res.status(404).json({ error: "CATALOG_ITEM_NOT_FOUND", message: "Catalog item not found." });
    return;
  }
  res.status(204).end();
});

router.get("/admin/events", requireStaff("manager"), async (req: TenantRequest, res) => {
  const rows = await db.query.events.findMany({
    where: eq(events.tenantId, req.tenantId!),
    orderBy: [asc(events.startAt)],
  });
  res.json({ events: rows });
});

router.post("/admin/events", requireStaff("manager"), async (req: TenantRequest, res) => {
  const parsed = createEventRequestSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  if (!await locationBelongsToTenant(req.tenantId!, parsed.data.locationId)) {
    res.status(400).json({ error: "INVALID_LOCATION", message: "Location is not part of this tenant." });
    return;
  }
  const [event] = await db.insert(events).values({
    ...parsed.data,
    tenantId: req.tenantId!,
  }).returning();
  res.status(201).json({ event });
});

router.patch("/admin/events/:id", requireStaff("manager"), async (req: TenantRequest, res) => {
  const parsed = updateEventRequestSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error.flatten());
  if (!await locationBelongsToTenant(req.tenantId!, parsed.data.locationId)) {
    res.status(400).json({ error: "INVALID_LOCATION", message: "Location is not part of this tenant." });
    return;
  }
  const [event] = await db.update(events).set({
    ...parsed.data,
    updatedAt: new Date(),
  }).where(and(
    eq(events.id, routeId(req.params.id)),
    eq(events.tenantId, req.tenantId!),
  )).returning();
  if (!event) {
    res.status(404).json({ error: "EVENT_NOT_FOUND", message: "Event not found." });
    return;
  }
  res.json({ event });
});

router.delete("/admin/events/:id", requireStaff("manager"), async (req: TenantRequest, res) => {
  const [event] = await db.delete(events).where(and(
    eq(events.id, routeId(req.params.id)),
    eq(events.tenantId, req.tenantId!),
  )).returning({ id: events.id });
  if (!event) {
    res.status(404).json({ error: "EVENT_NOT_FOUND", message: "Event not found." });
    return;
  }
  res.status(204).end();
});

router.get("/admin/reports/members-at-risk", requireStaff("manager"), async (req: TenantRequest, res) => {
  const start = typeof req.query.start === "string" ? new Date(req.query.start) : new Date(0);
  const end = typeof req.query.end === "string" ? new Date(req.query.end) : new Date();
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    res.status(400).json({ error: "INVALID_DATE_RANGE", message: "A valid start and end date are required." });
    return;
  }
  const cutoff = new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);
  const result = await db.execute(sql`
    SELECT
      m.id,
      m.name,
      m.email,
      max(r.redeemed_at) AS last_redemption_at
    FROM members m
    JOIN memberships ms
      ON ms.member_id = m.id
      AND ms.tenant_id = m.tenant_id
      AND ms.status = 'active'
    LEFT JOIN redemptions r
      ON r.member_id = m.id
      AND r.tenant_id = m.tenant_id
      AND r.redeemed_at >= ${start}
      AND r.redeemed_at <= ${end}
    WHERE m.tenant_id = ${req.tenantId!}
      AND m.status = 'active'
    GROUP BY m.id, m.name, m.email
    HAVING max(r.redeemed_at) IS NULL OR max(r.redeemed_at) < ${cutoff}
    ORDER BY max(r.redeemed_at) ASC NULLS FIRST, m.name ASC
  `);
  res.json({ members: result.rows, start, end, cutoff });
});

export default router;