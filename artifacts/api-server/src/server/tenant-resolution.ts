import type { NextFunction, Response } from "express";
import type { TenantRequest } from "./request-context";
import type { Tenant } from "../shared/schema";
import { db } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { tenants } from "@workspace/db/schema";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestedTenantSelector(req: TenantRequest): string | undefined {
  const principalTenantId = req.principal?.tenantId;
  if (principalTenantId) return principalTenantId;

  const headerTenantId = req.get("X-Tenant-Id");
  if (headerTenantId?.trim()) return headerTenantId.trim();

  const queryTenantId = req.query.tenantId;
  return typeof queryTenantId === "string" && queryTenantId.trim()
    ? queryTenantId.trim()
    : undefined;
}

async function activeTenantBySelector(selector: string): Promise<Tenant | undefined> {
  return db.query.tenants.findFirst({
    where: and(
      UUID_PATTERN.test(selector) ? eq(tenants.id, selector) : eq(tenants.slug, selector),
      eq(tenants.status, "active"),
    ),
  });
}

async function activeTenantBySlug(slug: string): Promise<Tenant | undefined> {
  return db.query.tenants.findFirst({
    where: and(eq(tenants.slug, slug), eq(tenants.status, "active")),
  });
}

export async function resolveTenant(
  req: TenantRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const selector = requestedTenantSelector(req);
    const tenant = selector ? await activeTenantBySelector(selector) : undefined;

    if (!tenant) {
      res.status(400).json({
        error: "TENANT_REQUIRED",
        message:
          "A resolvable active tenant is required. Provide an authenticated tenant, X-Tenant-Id, or tenantId.",
      });
      return;
    }

    req.tenant = tenant;
    next();
  } catch (error) {
    req.log.error({ err: error }, "Tenant resolution failed");
    res.status(500).json({
      error: "TENANT_RESOLUTION_FAILED",
      message: "Unable to resolve the requested tenant.",
    });
  }
}

export async function resolvePublicTenantBySlug(
  req: TenantRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const slug = req.params.slug;
    const tenant = typeof slug === "string" ? await activeTenantBySlug(slug) : undefined;

    if (!tenant) {
      res.status(400).json({
        error: "TENANT_REQUIRED",
        message: "The requested public tenant does not exist or is not active.",
      });
      return;
    }

    req.tenant = tenant;
    next();
  } catch (error) {
    req.log.error({ err: error }, "Public tenant resolution failed");
    res.status(500).json({
      error: "TENANT_RESOLUTION_FAILED",
      message: "Unable to resolve the requested public tenant.",
    });
  }
}