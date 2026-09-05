import type { Tenant } from "@workspace/db/schema";

export interface PosCapabilities {
  loyalty: boolean;
  menu: boolean;
  orders: boolean;
  discounts: boolean;
  payments: boolean;
}

export interface UnsupportedResult {
  supported: false;
}

export interface PosAdapter {
  readonly capabilities: PosCapabilities;
  lookupLoyaltyByPhone(
    phone: string,
  ): Promise<UnsupportedResult>;
  adjustLoyaltyPoints(
    memberId: string,
    points: number,
  ): Promise<UnsupportedResult>;
  fetchMenu(): Promise<UnsupportedResult>;
  submitOrder(order: unknown): Promise<UnsupportedResult>;
  applyDiscount(
    orderId: string,
    discount: unknown,
  ): Promise<UnsupportedResult>;
}

export class ManualAdapter implements PosAdapter {
  readonly capabilities: PosCapabilities = {
    loyalty: false,
    menu: false,
    orders: false,
    discounts: false,
    payments: false,
  };

  async lookupLoyaltyByPhone(_phone: string): Promise<UnsupportedResult> {
    return { supported: false };
  }

  async adjustLoyaltyPoints(
    _memberId: string,
    _points: number,
  ): Promise<UnsupportedResult> {
    return { supported: false };
  }

  async fetchMenu(): Promise<UnsupportedResult> {
    return { supported: false };
  }

  async submitOrder(_order: unknown): Promise<UnsupportedResult> {
    return { supported: false };
  }

  async applyDiscount(
    _orderId: string,
    _discount: unknown,
  ): Promise<UnsupportedResult> {
    return { supported: false };
  }
}

export function getAdapter(tenant: Tenant): PosAdapter {
  if (tenant.posProvider === "manual") {
    return new ManualAdapter();
  }

  // Unknown providers are intentionally safe until their adapter is implemented.
  return new ManualAdapter();
}