import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connectorTest = vi.hoisted(() => ({
  connectorNames: [] as string[],
  authorizationValues: [] as Array<string | null>,
  requestUrls: [] as string[],
  fetch: vi.fn(),
}));

vi.mock("@replit/connectors-sdk", () => ({
  ReplitConnectors: class {
    createProxyFetch(connectorName: string) {
      connectorTest.connectorNames.push(connectorName);
      return connectorTest.fetch;
    }
  },
}));

import {
  assertTapPassLiveEnvironment,
  assertTapPassSandboxEnvironment,
  getStripeClient,
  getTapPassBillingConfiguration,
  getTapPassSandboxConfiguration,
  TAPPASS_LIVE_ACCOUNT_ID,
  TAPPASS_SANDBOX_ACCOUNT_ID,
  verifyTapPassSandboxAccount,
} from "../src/server/stripe-client";

const env = { NODE_ENV: "development", STRIPE_BILLING_TEST_MODE: "true",
  TENVO_TAPPASS_SANDBOX_SECRET_KEY: "rk_test_synthetic_fixture" };

beforeEach(() => {
  connectorTest.fetch.mockReset();
  connectorTest.connectorNames.length = 0;
  connectorTest.authorizationValues.length = 0;
  connectorTest.requestUrls.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("explicit TapPass credential boundary", () => {
  it("requires a dedicated credential; never uses the managed connector", () => {
    expect(() => assertTapPassSandboxEnvironment({ ...env, TENVO_TAPPASS_SANDBOX_SECRET_KEY: undefined }))
      .toThrow("TENVO_TAPPASS_SANDBOX_SECRET_KEY");
  });
  it("accepts test restricted and standard keys only", () => {
    expect(assertTapPassSandboxEnvironment(env)).toBe("rk_test_synthetic_fixture");
    expect(assertTapPassSandboxEnvironment({ ...env, TENVO_TAPPASS_SANDBOX_SECRET_KEY: "sk_test_synthetic_fixture" }))
      .toBe("sk_test_synthetic_fixture");
    for (const key of ["sk_live_fixture", "rk_live_fixture", "pk_test_fixture", "invalid"]) {
      expect(() => assertTapPassSandboxEnvironment({ ...env, TENVO_TAPPASS_SANDBOX_SECRET_KEY: key }))
        .toThrow("test-mode");
    }
  });
  it("rejects production and missing explicit test opt-in", () => {
    expect(() => assertTapPassSandboxEnvironment({ ...env, NODE_ENV: "production" })).toThrow("disabled");
    expect(() => assertTapPassSandboxEnvironment({ ...env, STRIPE_BILLING_TEST_MODE: undefined })).toThrow("STRIPE_BILLING_TEST_MODE");
  });
  it("rejects masked or malformed test credentials before making a request", () => {
    for (const key of ["sk_test_masked…", "rk_test_******", "sk_test_bad\nheader", "sk_test_"]) {
      expect(() => assertTapPassSandboxEnvironment({ ...env, TENVO_TAPPASS_SANDBOX_SECRET_KEY: key }))
        .toThrow("complete, unmasked");
    }
  });
  it("checks the authenticated platform account before returning a client", async () => {
    const correct = { accounts: { retrieve: vi.fn().mockResolvedValue({ id: TAPPASS_SANDBOX_ACCOUNT_ID }) } };
    expect(await verifyTapPassSandboxAccount(correct)).toBe(correct);
    const wrong = { accounts: { retrieve: vi.fn().mockResolvedValue({ id: "acct_1ULrphCV1oKh355W" }) } };
    await expect(verifyTapPassSandboxAccount(wrong)).rejects.toThrow("account mismatch");
  });
  it("does not expose provider errors or sensitive contents", async () => {
    const denied = { accounts: { retrieve: vi.fn().mockRejectedValue(new Error("synthetic-sensitive-provider-body")) } };
    await expect(verifyTapPassSandboxAccount(denied)).rejects.toThrow("account-read permission");
    try { await verifyTapPassSandboxAccount(denied); } catch (error) {
      expect(String(error)).not.toContain("synthetic-sensitive-provider-body");
    }
  });
  it("reports readiness without returning credential values", () => {
    const report = getTapPassSandboxConfiguration({ ...env, TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET: "whsec_synthetic_fixture" });
    expect(report.credentialConfigured).toBe(true);
    expect(report.webhookConfigured).toBe(true);
    expect(JSON.stringify(report)).not.toContain("synthetic_fixture");
  });

  it("allows live billing only in production and resolves its credential through Replit", () => {
    expect(() => assertTapPassLiveEnvironment({ NODE_ENV: "development" }))
      .toThrow("only in production");
    expect(assertTapPassLiveEnvironment({ NODE_ENV: "production" })).toBeUndefined();
    expect(getTapPassBillingConfiguration({ NODE_ENV: "production" })).toMatchObject({
      mode: "live",
      credentialConfigured: true,
    });
  });

  it("uses the Stripe connector in production and strips the SDK Authorization placeholder", async () => {
    vi.stubEnv("NODE_ENV", "production");
    connectorTest.fetch.mockImplementation(async (input: string | URL, init?: RequestInit) => {
      connectorTest.requestUrls.push(String(input));
      connectorTest.authorizationValues.push(new Headers(init?.headers).get("authorization"));
      return new Response(JSON.stringify({ id: TAPPASS_LIVE_ACCOUNT_ID, object: "account" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    await expect(getStripeClient()).resolves.toBeDefined();

    expect(connectorTest.connectorNames).toEqual(["stripe"]);
    expect(connectorTest.requestUrls).toHaveLength(1);
    expect(new URL(connectorTest.requestUrls[0]).origin).toBe("https://api.stripe.com");
    expect(new URL(connectorTest.requestUrls[0]).pathname).toBe("/v1/account");
    expect(connectorTest.authorizationValues).toEqual([null]);
  });

  it("fails closed on connector errors and a mismatched live platform account", async () => {
    vi.stubEnv("NODE_ENV", "production");
    connectorTest.fetch.mockRejectedValue(new Error("synthetic-sensitive-proxy-body"));
    await expect(getStripeClient()).rejects.toThrow("account verification failed");
    await expect(getStripeClient()).rejects.not.toThrow("synthetic-sensitive-proxy-body");

    connectorTest.fetch.mockReset();
    connectorTest.fetch.mockImplementation(async () => new Response(
      JSON.stringify({ id: "acct_wrong", object: "account" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ));
    await expect(getStripeClient()).rejects.toThrow("account mismatch");
  });
});