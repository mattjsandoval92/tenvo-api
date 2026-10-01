import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isComplimentaryLoyaltyPlan: vi.fn(),
  createFreeSubscription: vi.fn(),
  createSubscriptionCheckout: vi.fn(),
  stripeClient: vi.fn(),
}));

vi.mock("../src/server/services/stripe-billing", () => ({
  BillingRequestError: class BillingRequestError extends Error {
    code: string;
    status: number;
    constructor(code: string, message: string, status: number) {
      super(message);
      this.code = code;
      this.status = status;
    }
  },
  cancelSubscriptionAtPeriodEnd: vi.fn(),
  completeConnectOnboarding: vi.fn(),
  createConnectAccountLink: vi.fn(),
  createFreeSubscription: mocks.createFreeSubscription,
  createSubscriptionCheckout: mocks.createSubscriptionCheckout,
  isComplimentaryLoyaltyPlan: mocks.isComplimentaryLoyaltyPlan,
  stripeClient: mocks.stripeClient,
}));

vi.mock("../src/middlewares/auth", () => ({
  requireMember: (req: any, _res: any, next: () => void) => {
    req.tenantId = "tenant-club";
    req.memberId = "member-1";
    req.log = { info: vi.fn(), error: vi.fn() };
    next();
  },
  requireStaff: () => (_req: any, _res: any, next: () => void) => next(),
}));

import stripeBillingRouter from "../src/routes/stripe-billing";

describe("Stripe subscription route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("routes a paid club plan to connected-account checkout without entering the free path", async () => {
    const stripe = { id: "mock-stripe-client" };
    mocks.isComplimentaryLoyaltyPlan.mockResolvedValue(false);
    mocks.stripeClient.mockResolvedValue(stripe);
    mocks.createSubscriptionCheckout.mockResolvedValue({
      id: "cs_club_test",
      url: "https://checkout.stripe.test/session",
    });
    const app = express();
    app.use(express.json());
    app.use(stripeBillingRouter);

    const response = await request(app)
      .post("/memberships/subscribe")
      .send({ planId: "club-paid-plan" });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      checkoutUrl: "https://checkout.stripe.test/session",
      sessionId: "cs_club_test",
    });
    expect(mocks.isComplimentaryLoyaltyPlan).toHaveBeenCalledWith(
      "tenant-club",
      "club-paid-plan",
    );
    expect(mocks.createFreeSubscription).not.toHaveBeenCalled();
    expect(mocks.createSubscriptionCheckout).toHaveBeenCalledWith(
      "tenant-club",
      "member-1",
      "club-paid-plan",
      stripe,
    );
  });
});