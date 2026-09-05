import type { NextFunction, Response } from "express";
import { getTenantById } from "./storage";
import type { TenantRequest } from "./request-context";
import type { Tenant } from "../shared/schema";
import { db } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { tenants } from "@workspace/db/schema";

function requestedTenantId(req: TenantRequest): string | undefined {
  const principalTenantId = req.principal?.tenantId;
  if (principalTenantId) return principalTenantId;

  const headerTenantId = req.get("X-Tenant-Id");
  if (headerTenantId) return headerTenantId;

  const queryTenantId = req.query.tenantId;
  return typeof queryTenantId === "string" ? queryTenantId : undefined;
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
    const candidateId = requestedTenantId(req);
    const tenant = candidateId ? await getTenantById(candidateId) : undefined;

    if (!tenant || tenant.status !== "active") {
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