import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  constructStripeEvent,
  TAPPASS_CONNECTED_TEST_ACCOUNT_ID,
  TAPPASS_LIVE_ACCOUNT_ID,
  TAPPASS_SANDBOX_ACCOUNT_ID,
} from "../src/server/stripe-client";

const { retrieveAccount } = vi.hoisted(() => ({ retrieveAccount: vi.fn() }));
vi.mock("@replit/connectors-sdk", () => ({
  ReplitConnectors: class {
    createProxyFetch() {
      return async () => new Response();
    }
  },
}));

vi.mock("stripe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("stripe")>();
  class IsolatedStripe extends actual.default {
    constructor(...args: ConstructorParameters<typeof actual.default>) {
      super(...args);
      this.accounts.retrieve = retrieveAccount;
    }
  }
  return { ...actual, default: IsolatedStripe };
});

const signingSecret = "whsec_synthetic_fixture_only";
const signer = new Stripe("sk_test_synthetic_fixture_only");
function signedEvent(overrides: Record<string, unknown> = {}) {
  const body = Buffer.from(JSON.stringify({
    id: "evt_synthetic",
    object: "event",
    type: "invoice.paid",
    account: TAPPASS_CONNECTED_TEST_ACCOUNT_ID,
    livemode: false,
    data: { object: {} },
    ...overrides,
  }));
  const signature = signer.webhooks.generateTestHeaderString({ payload: body.toString(), secret: signingSecret });
  return { body, signature };
}

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("STRIPE_BILLING_TEST_MODE", "true");
  vi.stubEnv("TENVO_TAPPASS_SANDBOX_SECRET_KEY", "rk_test_synthetic_fixture_only");
  vi.stubEnv("TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET", signingSecret);
  retrieveAccount.mockResolvedValue({ id: TAPPASS_SANDBOX_ACCOUNT_ID });
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("signed selected-merchant sandbox webhooks", () => {
  it("accepts only a valid signature, selected platform, selected merchant and test event", async () => {
    const { body, signature } = signedEvent();
    expect((await constructStripeEvent(body, signature)).id).toBe("evt_synthetic");
    expect(retrieveAccount).toHaveBeenCalledOnce();
  });
  it("rejects payload tampering", async () => {
    const { body, signature } = signedEvent();
    await expect(constructStripeEvent(Buffer.concat([body, Buffer.from(" ")]), signature)).rejects.toThrow();
  });
  it("rejects live and other-account events even with valid signatures", async () => {
    for (const override of [{ livemode: true }, { account: "acct_other" }, { account: undefined }]) {
      const { body, signature } = signedEvent(override);
      await expect(constructStripeEvent(body, signature)).rejects.toThrow();
    }
  });
  it("rejects mismatched credentials before processing an event", async () => {
    retrieveAccount.mockResolvedValue({ id: "acct_1ULrphCV1oKh355W" });
    const { body, signature } = signedEvent();
    await expect(constructStripeEvent(body, signature)).rejects.toThrow("account mismatch");
  });
  it("requires the explicitly named signing credential", async () => {
    vi.stubEnv("TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET", "");
    const { body, signature } = signedEvent();
    await expect(constructStripeEvent(body, signature)).rejects.toThrow("TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET");
    expect(retrieveAccount).not.toHaveBeenCalled();
  });
  it("rejects old signatures", async () => {
    const { body } = signedEvent();
    const signature = signer.webhooks.generateTestHeaderString({
      payload: body.toString(), secret: signingSecret, timestamp: Math.floor(Date.now() / 1000) - 1000,
    });
    await expect(constructStripeEvent(body, signature)).rejects.toThrow();
  });

  it("accepts a correctly signed live event for a different connected tenant at the configured snapshot version", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("TENVO_TAPPASS_LIVE_WEBHOOK_SECRET", signingSecret);
    retrieveAccount.mockResolvedValue({ id: TAPPASS_LIVE_ACCOUNT_ID });
    const { body, signature } = signedEvent({
      account: "acct_live_second_tenant",
      api_version: "2026-08-26.dahlia",
      livemode: true,
    });

    const event = await constructStripeEvent(body, signature);

    expect(event.account).toBe("acct_live_second_tenant");
    expect(event.api_version).toBe("2026-08-26.dahlia");
    expect(event.livemode).toBe(true);
    expect(retrieveAccount).toHaveBeenCalledWith(null);
  });
});