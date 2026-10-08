import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  getTenantMode: vi.fn(),
}));

vi.mock("@workspace/db", () => ({
  clubLookupRateLimits: {},
  db: { execute: mocks.execute },
  events: {},
}));
vi.mock("../src/middlewares/auth", () => ({
  requireMember: (req: any, _res: any, next: () => void) => {
    req.tenantId = "hammer-tenant";
    next();
  },
  requireStaff: () => (req: any, _res: any, next: () => void) => {
    req.tenantId = "hammer-tenant";
    req.session = { staffRole: "platform_admin" };
    next();
  },
}));
vi.mock("../src/server/services/tenant-mode", () => ({
  getTenantMode: mocks.getTenantMode,
}));
vi.mock("../src/server/services/member-identification", () => ({
  getOrCreateMemberIdentification: vi.fn(),
  IdentificationMemberNotFoundError: class extends Error {},
  MemberCodeCapacityExhaustedError: class extends Error {},
}));
vi.mock("../src/server/services/club-tiers", () => ({
  ClubTierConflictError: class extends Error {},
  ClubTierTenantScopeError: class extends Error {},
  installHammerClubTiers: vi.fn(),
}));

import clubRouter from "../src/routes/club";

const tenantRow = {
  operating_mode: "club",
  stripe_account_id: "acct_hammer",
  stripe_onboarding_complete: true,
};
const planRow = {
  id: "paid-mug-plan",
  name: "Mug Club (Paid)",
  description: "Paid monthly tier",
  priceCents: 1500,
  billingCadence: "monthly",
  benefits: [],
  stripePriceId: "price_existing",
  active: true,
};

function createApp() {
  const app = express();
  app.use(clubRouter);
  return app;
}

function mockClubPlanQueries() {
  mocks.execute
    .mockResolvedValueOnce({ rows: [tenantRow] })
    .mockResolvedValueOnce({ rows: [planRow] });
}

describe("club plan readiness response", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getTenantMode.mockResolvedValue("club");
  });

  it("includes the actual plan active state for tenant-admin readiness", async () => {
    mockClubPlanQueries();

    const response = await request(createApp())
      .get("/admin/club/plans")
      .expect(200);

    expect(response.body.plans).toMatchObject([
      { id: "paid-mug-plan", active: true, stripeConfigured: true },
    ]);
    expect(response.body.checkoutReady).toBe(true);
  });

  it("keeps activation metadata out of the customer plan response", async () => {
    mockClubPlanQueries();

    const response = await request(createApp())
      .get("/club/plans")
      .expect(200);

    expect(response.body.plans).toHaveLength(1);
    expect(response.body.plans[0]).not.toHaveProperty("active");
  });
});
