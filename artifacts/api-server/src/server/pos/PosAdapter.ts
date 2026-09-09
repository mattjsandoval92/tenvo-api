import type { Tenant } from "@workspace/db/schema";

export interface PosCapabilities {
  membershipCustomerMatching: boolean;
  redemptionSynchronization: boolean;
  loyalty: boolean;
  menu: boolean;
  orders: boolean;
  discounts: boolean;
  payments: boolean;
}

export interface UnsupportedResult {
  supported: false;
  reason: "unsupported";
}

export interface PosCustomerMatchRequest {
  tenantId: string;
  memberId: string;
  phone?: string | null;
  email?: string | null;
}

export interface PosRedemptionSyncRequest {
  tenantId: string;
  redemptionId: string;
  memberId: string;
  benefitKey: string;
  quantity: number;
  occurredAt: Date;
}

export interface PosAdapter {
  readonly capabilities: PosCapabilities;
  matchMembershipCustomer(request: PosCustomerMatchRequest): Promise<UnsupportedResult>;
  synchronizeRedemption(request: PosRedemptionSyncRequest): Promise<UnsupportedResult>;
  lookupLoyaltyByPhone(phone: string): Promise<UnsupportedResult>;
  adjustLoyaltyPoints(memberId: string, points: number): Promise<UnsupportedResult>;
  fetchMenu(): Promise<UnsupportedResult>;
  submitOrder(order: unknown): Promise<UnsupportedResult>;
  applyDiscount(orderId: string, discount: unknown): Promise<UnsupportedResult>;
}

/** Manual operation is the only supported provider until a real POS adapter exists. */
export class ManualAdapter implements PosAdapter {
  readonly capabilities: PosCapabilities = {
    membershipCustomerMatching: false,
    redemptionSynchronization: false,
    loyalty: false,
    menu: false,
    orders: false,
    discounts: false,
    payments: false,
  };

  async matchMembershipCustomer(_request: PosCustomerMatchRequest): Promise<UnsupportedResult> {
    return { supported: false, reason: "unsupported" };
  }
  async synchronizeRedemption(_request: PosRedemptionSyncRequest): Promise<UnsupportedResult> {
    return { supported: false, reason: "unsupported" };
  }
  async lookupLoyaltyByPhone(_phone: string): Promise<UnsupportedResult> {
    return { supported: false, reason: "unsupported" };
  }
  async adjustLoyaltyPoints(_memberId: string, _points: number): Promise<UnsupportedResult> {
    return { supported: false, reason: "unsupported" };
  }
  async fetchMenu(): Promise<UnsupportedResult> {
    return { supported: false, reason: "unsupported" };
  }
  async submitOrder(_order: unknown): Promise<UnsupportedResult> {
    return { supported: false, reason: "unsupported" };
  }
  async applyDiscount(_orderId: string, _discount: unknown): Promise<UnsupportedResult> {
    return { supported: false, reason: "unsupported" };
  }
}

export function getAdapter(tenant: Tenant): PosAdapter {
  if (tenant.posProvider === "manual") return new ManualAdapter();
  // Unknown providers are intentionally safe until their adapter is implemented.
  return new ManualAdapter();
}