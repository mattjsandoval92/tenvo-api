import type { Request } from "express";
import type { AuthenticatedPrincipal } from "../shared/types";
import type { Tenant } from "../shared/schema";

export type TenantRequest = Request & {
  principal?: AuthenticatedPrincipal;
  tenant?: Tenant;
  /** Set only by authenticated middleware; never sourced from client input. */
  tenantId?: string;
};