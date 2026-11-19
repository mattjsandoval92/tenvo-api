export type RewardsTestOperation = {
  id: string; requestId: string; kind: "purchase" | "redeem";
  state: "pending" | "confirmed" | "failed" | "needs_review";
  synthetic: true; amountCents: number; currency: "USD"; rewardTierId: string | null;
  orderId: string | null; paymentId: string | null; rewardId: string | null;
  errorCode: string | null; createdAt: string; updatedAt: string;
};
export type RewardsTestDevice = { id: string; name: string; expiresAt: string; revokedAt: string | null; createdAt: string };
export type RewardsTestSnapshot = {
  enabled: boolean; configured: boolean; storageReady: boolean; ready: boolean;
  setupNeeded: string[]; message?: string;
  eventCursor: string;
  workspace: null | { id: string; label: string; environment: "sandbox"; merchantId: string; locationId: string; programId: string };
  points: null | { available: number; lifetime: number; customerLabel: string };
  tiers: Array<{ id: string; name: string; points: number }>;
  activity: Array<{ id: string; type: string; points: number | null; createdAt: string }>;
  operations: RewardsTestOperation[]; devices?: RewardsTestDevice[];
};
export type RewardsTestIntent = {
  workspaceId?: string;
  requestId: string; kind: "purchase" | "redeem"; amountCents: number;
  rewardTierId?: string; confirmed: true;
};
