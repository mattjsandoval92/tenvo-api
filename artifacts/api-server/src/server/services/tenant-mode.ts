import type { NextFunction, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import type { TenantRequest } from "../request-context";

export type TenantOperatingMode = "loyalty" | "club";

type ModeRow = { operating_mode: TenantOperatingMode };
const rows = <T>(result: { rows: unknown[] }): T[] => result.rows as T[];

export class LoyaltyModeDisabledError extends Error {
  readonly code = "FEATURE_DISABLED_IN_CLUB_MODE";
  readonly status = 403;

  constructor() {
    super("This feature is unavailable in club-only mode.");
    this.name = "LoyaltyModeDisabledError";
  }
}

export async function getTenantMode(
  tenantId: string,
): Promise<TenantOperatingMode> {
  const result = await db.execute(sql`
    SELECT operating_mode FROM tenants WHERE id = ${tenantId} LIMIT 1
  `);
  const mode = rows<ModeRow>(result)[0]?.operating_mode;
  if (mode !== "loyalty" && mode !== "club") {
    throw new Error("Tenant operating mode is unavailable.");
  }
  return mode;
}

export async function assertLoyaltyMode(tenantId: string): Promise<void> {
  if ((await getTenantMode(tenantId)) !== "loyalty") {
    throw new LoyaltyModeDisabledError();
  }
}

export async function requireLoyaltyMode(
  req: TenantRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.tenantId) {
    res.status(403).json({
      error: "TENANT_CONTEXT_REQUIRED",
      message: "A tenant context is required.",
    });
    return;
  }

  try {
    await assertLoyaltyMode(req.tenantId);
    next();
  } catch (error) {
    if (error instanceof LoyaltyModeDisabledError) {
      res.status(403).json({
        error: error.code,
        message: error.message,
      });
      return;
    }
    req.log.error({ tenantId: req.tenantId }, "Tenant mode lookup failed");
    res.status(500).json({
      error: "TENANT_MODE_LOOKUP_FAILED",
      message: "Unable to verify the tenant operating mode.",
    });
  }
}