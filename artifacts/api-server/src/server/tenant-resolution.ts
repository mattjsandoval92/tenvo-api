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
    let tenant = candidateId ? await getTenantById(candidateId) : undefined;

    // The public config route is explicitly addressed by slug; it is not a default.
    const routeSlug = req.params.slug;
    if (
      !tenant &&
      typeof routeSlug === "string" &&
      req.path === `/tenant/${routeSlug}`
    ) {
      tenant = await activeTenantBySlug(routeSlug);
    }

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