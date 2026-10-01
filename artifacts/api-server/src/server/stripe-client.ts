import Stripe from "stripe";

// These are the explicitly selected Tenvo accounts, not the sandbox provisioned
// by Replit's managed connector. No connector fallback is permitted here.
export const TAPPASS_SANDBOX_ACCOUNT_ID = "acct_1UJmbgGR7kIBjgjs";
export const TAPPASS_CONNECTED_TEST_ACCOUNT_ID = "acct_1UJmcvGR7keIHPVL";

type SandboxEnvironment = Partial<Record<
  "NODE_ENV" | "STRIPE_BILLING_TEST_MODE" |
  "TENVO_TAPPASS_SANDBOX_SECRET_KEY" | "TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET", string>>;

export function getTapPassSandboxConfiguration(env: SandboxEnvironment = process.env) {
  return {
    credentialConfigured: Boolean(env.TENVO_TAPPASS_SANDBOX_SECRET_KEY),
    webhookConfigured: Boolean(env.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET),
    testModeEnabled: env.STRIPE_BILLING_TEST_MODE === "true",
    expectedPlatformAccountId: TAPPASS_SANDBOX_ACCOUNT_ID,
    expectedConnectedAccountId: TAPPASS_CONNECTED_TEST_ACCOUNT_ID,
    productionDisabled: env.NODE_ENV === "production",
  };
}

export function assertTapPassSandboxEnvironment(env: SandboxEnvironment): string {
  if (env.NODE_ENV === "production") {
    throw new Error("TapPass sandbox billing is disabled in production.");
  }
  if (env.STRIPE_BILLING_TEST_MODE !== "true") {
    throw new Error("TapPass sandbox billing requires STRIPE_BILLING_TEST_MODE=true.");
  }
  const key = env.TENVO_TAPPASS_SANDBOX_SECRET_KEY;
  if (!key) {
    throw new Error("TENVO_TAPPASS_SANDBOX_SECRET_KEY is required; the managed Stripe sandbox is not used.");
  }
  if (!/^(sk|rk)_test_/.test(key)) {
    throw new Error("TENVO_TAPPASS_SANDBOX_SECRET_KEY must be a Stripe test-mode key.");
  }
  if (!/^(sk|rk)_test_[A-Za-z0-9_]+$/.test(key)) {
    throw new Error("TENVO_TAPPASS_SANDBOX_SECRET_KEY must be a complete, unmasked test-mode key.");
  }
  return key;
}

/** Verify the authenticated platform before returning any usable billing client. */
export async function verifyTapPassSandboxAccount<T extends {
  accounts: { retrieve(id: null): PromiseLike<{ id: string }> };
}>(stripe: T): Promise<T> {
  let account: { id: string };
  try {
    account = await stripe.accounts.retrieve(null);
  } catch {
    // Never expose provider bodies, credentials, or transport details.
    throw new Error("TapPass sandbox account verification failed. Check the credential and account-read permission.");
  }
  if (account.id !== TAPPASS_SANDBOX_ACCOUNT_ID) {
    throw new Error("Stripe credential account mismatch: the selected TapPass sandbox is required.");
  }
  return stripe;
}

export async function getStripeClient(): Promise<Stripe> {
  const key = assertTapPassSandboxEnvironment(process.env);
  return verifyTapPassSandboxAccount(new Stripe(key, {
    timeout: 10_000,
    maxNetworkRetries: 0,
  }));
}

export async function constructStripeEvent(
  payload: Buffer,
  signature: string,
): Promise<Stripe.Event> {
  const webhookSecret = process.env.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET;
  if (!webhookSecret || !webhookSecret.startsWith("whsec_")) {
    throw new Error("TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET is required for signed sandbox webhooks.");
  }
  const stripe = await getStripeClient();
  const event = await stripe.webhooks.constructEventAsync(payload, signature, webhookSecret);
  if (event.livemode !== false) {
    throw new Error("Live Stripe events are disabled for TapPass sandbox billing.");
  }
  if (event.account !== TAPPASS_CONNECTED_TEST_ACCOUNT_ID) {
    throw new Error("Stripe webhook is not from the selected connected test merchant.");
  }
  return event;
}