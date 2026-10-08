import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  link: vi.fn(),
  prices: vi.fn(),
  mapPrice: vi.fn(),
  stripeClient: vi.fn(),
  config: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../src/middlewares/auth", () => ({
  requireStaff: () => (req: any, _res: any, next: () => void) => {
    req.tenantId = req.header("x-test-unscoped-admin") === "true"
      ? undefined
      : "hammer-tenant";
    req.session = { staffRole: req.header("x-test-role") ?? "owner" };
    next();
  },
}));
vi.mock("../src/server/services/stripe-billing", () => ({
  stripeClient: mocks.stripeClient,
  BillingRequestError: class BillingRequestError extends Error {
    status = 503;
    code = "STRIPE_TEST_MODE_REQUIRED";
  },
}));
vi.mock("../src/server/services/owner-stripe-billing", () => ({
  OwnerBillingError: class OwnerBillingError extends Error {
    status = 409;
    code = "TEST_BILLING_ERROR";
  },
  getTapPassOwnerBillingStatus: mocks.status,
  linkTapPassMerchantAccountForTenant: mocks.link,
  listVerifiedTapPassClubPrices: mocks.prices,
  mapVerifiedTapPassPrice: mocks.mapPrice,
}));
vi.mock("../src/server/stripe-client", () => ({
  getTapPassBillingConfiguration: mocks.config,
}));

import ownerStripeBillingRouter from "../src/routes/owner-stripe-billing";

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).log = { info: mocks.info, error: mocks.error };
    next();
  });
  app.use(ownerStripeBillingRouter);
  return app;
}

describe("tenant-scoped Stripe billing routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.config.mockReturnValue({
      mode: "sandbox",
      credentialConfigured: true,
      expectedConnectedAccountId: "acct_1UJmcvGR7keIHPVL",
    });
  });

  it("keeps billing controls unavailable to managers and staff", async () => {
    mocks.status.mockResolvedValue({ credentialConfigured: false });
    const app = createApp();
    await request(app)
      .get("/admin/stripe/billing/status")
      .set("x-test-role", "manager")
      .expect(403)
      .expect(({ body }) => expect(body.error).toBe("OWNER_OR_PLATFORM_ADMIN_REQUIRED"));
    await request(app)
      .get("/admin/stripe/club-prices")
      .set("x-test-role", "staff")
      .expect(403);
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.prices).not.toHaveBeenCalled();
  });

  it("allows a platform admin to view and map billing only in the selected tenant context", async () => {
    mocks.status.mockResolvedValue({ mode: "live", linkedToTenant: false });
    const app = createApp();
    const status = await request(app)
      .get("/admin/stripe/billing/status")
      .set("x-test-role", "platform_admin")
      .expect(200);
    expect(status.body).toMatchObject({ mode: "live", linkedToTenant: false });
    expect(mocks.status).toHaveBeenCalledWith("hammer-tenant");

    mocks.mapPrice.mockResolvedValue({ tenantId: "hammer-tenant", mapped: true });
    await request(app)
      .post("/admin/stripe/club-prices/map")
      .set("x-test-role", "platform_admin")
      .set("Host", "tenvo.test")
      .set("Origin", "http://tenvo.test")
      .send({ planId: "paid-mug", priceId: "price_verified" })
      .expect(200);
    expect(mocks.mapPrice).toHaveBeenCalledWith({
      tenantId: "hammer-tenant",
      planId: "paid-mug",
      priceId: "price_verified",
    });
    expect(mocks.info).toHaveBeenCalledWith({
      tenantId: "hammer-tenant",
      planId: "paid-mug",
      priceId: "price_verified",
      actorRole: "platform_admin",
    }, "TapPass club price mapped to tenant plan");

    await request(app)
      .get("/admin/stripe/billing/status")
      .set("x-test-role", "platform_admin")
      .set("x-test-unscoped-admin", "true")
      .expect(403)
      .expect(({ body }) => expect(body.error).toBe("STAFF_TENANT_CONTEXT_REQUIRED"));
    expect(mocks.status).toHaveBeenCalledTimes(1);
  });

  it("allows a scoped platform admin to link the existing merchant and records the tenant-scoped action", async () => {
    const stripe = { id: "test-stripe-client" };
    mocks.config.mockReturnValue({
      mode: "live",
      credentialConfigured: true,
      expectedConnectedAccountId: "acct_hammer",
    });
    mocks.stripeClient.mockResolvedValue(stripe);
    mocks.link.mockResolvedValue({
      accountId: "acct_hammer",
      onboardingComplete: true,
    });

    await request(createApp())
      .post("/admin/stripe/connect")
      .set("x-test-role", "platform_admin")
      .set("Host", "tenvo.test")
      .set("Origin", "http://tenvo.test")
      .send({})
      .expect(200)
      .expect(({ body }) => expect(body).toMatchObject({
        accountId: "acct_hammer",
        onboardingComplete: true,
      }));

    expect(mocks.link).toHaveBeenCalledWith("hammer-tenant", stripe);
    expect(mocks.info).toHaveBeenCalledWith({
      tenantId: "hammer-tenant",
      connectedAccountId: "acct_hammer",
      actorRole: "platform_admin",
    }, "TapPass merchant linked to tenant");
  });

  it("exposes status to an owner without exposing credentials", async () => {
    mocks.status.mockResolvedValue({
      credentialConfigured: true,
      webhookConfigured: true,
      expectedPlatformAccountId: "acct_1UJmbgGR7kIBjgjs",
    });
    const response = await request(createApp())
      .get("/admin/stripe/billing/status")
      .set("x-test-role", "owner")
      .expect(200);
    expect(response.body).toMatchObject({
      credentialConfigured: true,
      expectedPlatformAccountId: "acct_1UJmbgGR7kIBjgjs",
    });
    expect(JSON.stringify(response.body)).not.toMatch(/sk_(?:test|live)_/);
    expect(mocks.status).toHaveBeenCalledWith("hammer-tenant");
  });

  it("rejects cross-origin price mapping requests before invoking the mapping service", async () => {
    await request(createApp())
      .post("/admin/stripe/club-prices/map")
      .set("x-test-role", "owner")
      .set("Origin", "https://attacker.example")
      .send({
        planId: "paid-mug",
        priceId: "price_test",
        stripeAccountId: "acct_unrelated",
      })
      .expect(403)
      .expect(({ body }) => expect(body.error).toBe("ORIGIN_NOT_ALLOWED"));
    expect(mocks.mapPrice).not.toHaveBeenCalled();
  });

  it("returns owner-controlled verified prices for the authenticated tenant only", async () => {
    mocks.prices.mockResolvedValue({
      platformAccountId: "acct_1UJmbgGR7kIBjgjs",
      connectedAccountId: "acct_1UJmcvGR7keIHPVL",
      plans: [],
    });
    const response = await request(createApp())
      .get("/admin/stripe/club-prices")
      .set("x-test-role", "owner")
      .expect(200);
    expect(response.body.connectedAccountId).toBe("acct_1UJmcvGR7keIHPVL");
    expect(mocks.prices).toHaveBeenCalledWith("hammer-tenant");
  });
});