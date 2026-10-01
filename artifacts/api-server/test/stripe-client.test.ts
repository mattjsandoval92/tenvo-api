import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertTapPassSandboxEnvironment,
  getTapPassSandboxConfiguration,
  TAPPASS_SANDBOX_ACCOUNT_ID,
  verifyTapPassSandboxAccount,
} from "../src/server/stripe-client";

const env = { NODE_ENV: "development", STRIPE_BILLING_TEST_MODE: "true",
  TENVO_TAPPASS_SANDBOX_SECRET_KEY: "rk_test_synthetic_fixture" };

afterEach(() => vi.restoreAllMocks());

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
});