import { ReplitConnectors } from "@replit/connectors-sdk";
import Stripe from "stripe";

// Live billing is resolved through the production Replit Stripe connection.
// Sandbox billing continues to use its separate, explicit TapPass credential.
export const TAPPASS_SANDBOX_ACCOUNT_ID = "acct_1UJmbgGR7kIBjgjs";
export const TAPPASS_CONNECTED_TEST_ACCOUNT_ID = "acct_1UJmcvGR7keIHPVL";
export const TAPPASS_LIVE_ACCOUNT_ID = "acct_1UJmZW2fEW8lhPdR";
export const TAPPASS_CONNECTED_LIVE_ACCOUNT_ID = "acct_1UNmi6K0wEb3Z7Rn";

type TapPassEnvironment = Partial<Record<
  | "NODE_ENV"
  | "STRIPE_BILLING_TEST_MODE"
  | "TENVO_TAPPASS_SANDBOX_SECRET_KEY"
  | "TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET"
  | "TENVO_TAPPASS_LIVE_WEBHOOK_SECRET",
  string
>>;

export function getTapPassBillingConfiguration(env: TapPassEnvironment = process.env) {
  const live = env.NODE_ENV === "production";
  return {
    mode: live ? "live" as const : "sandbox" as const,
    credentialConfigured: live || Boolean(env.TENVO_TAPPASS_SANDBOX_SECRET_KEY),
    webhookConfigured: Boolean(
      live ? env.TENVO_TAPPASS_LIVE_WEBHOOK_SECRET : env.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET,
    ),
    testModeEnabled: !live && env.STRIPE_BILLING_TEST_MODE === "true",
    expectedPlatformAccountId: live ? TAPPASS_LIVE_ACCOUNT_ID : TAPPASS_SANDBOX_ACCOUNT_ID,
    expectedConnectedAccountId: live
      ? TAPPASS_CONNECTED_LIVE_ACCOUNT_ID
      : TAPPASS_CONNECTED_TEST_ACCOUNT_ID,
  };
}

export function getTapPassSandboxConfiguration(env: TapPassEnvironment = process.env) {
  const configuration = getTapPassBillingConfiguration(env);
  return {
    credentialConfigured: env.NODE_ENV !== "production" && Boolean(env.TENVO_TAPPASS_SANDBOX_SECRET_KEY),
    webhookConfigured: env.NODE_ENV !== "production" && Boolean(env.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET),
    testModeEnabled: configuration.testModeEnabled,
    expectedPlatformAccountId: TAPPASS_SANDBOX_ACCOUNT_ID,
    expectedConnectedAccountId: TAPPASS_CONNECTED_TEST_ACCOUNT_ID,
    productionDisabled: env.NODE_ENV === "production",
  };
}

export function assertTapPassSandboxEnvironment(env: TapPassEnvironment): string {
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

export function assertTapPassLiveEnvironment(env: TapPassEnvironment): void {
  if (env.NODE_ENV !== "production") {
    throw new Error("TapPass live billing is available only in production.");
  }
}

/** Verify the authenticated TapPass platform before using its billing client. */
export async function verifyTapPassPlatformAccount<T extends {
  accounts: { retrieve(id: null): PromiseLike<{ id: string }> };
}>(stripe: T, expectedAccountId: string, mode: "live" | "sandbox"): Promise<T> {
  let account: { id: string };
  try {
    account = await stripe.accounts.retrieve(null);
  } catch {
    // Never expose provider bodies, credentials, or transport details.
    throw new Error(`TapPass ${mode} account verification failed. Check the credential and account-read permission.`);
  }
  if (account.id !== expectedAccountId) {
    throw new Error(`Stripe credential account mismatch: the selected TapPass ${mode} account is required.`);
  }
  return stripe;
}

export async function verifyTapPassSandboxAccount<T extends {
  accounts: { retrieve(id: null): PromiseLike<{ id: string }> };
}>(stripe: T): Promise<T> {
  return verifyTapPassPlatformAccount(stripe, TAPPASS_SANDBOX_ACCOUNT_ID, "sandbox");
}

export async function verifyTapPassLiveAccount<T extends {
  accounts: { retrieve(id: null): PromiseLike<{ id: string }> };
}>(stripe: T): Promise<T> {
  return verifyTapPassPlatformAccount(stripe, TAPPASS_LIVE_ACCOUNT_ID, "live");
}

function createProductionStripeClient(): Stripe {
  const connectorFetch = new ReplitConnectors().createProxyFetch("stripe");
  const fetchThroughConnector: typeof fetch = async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    if (target.origin !== "https://api.stripe.com") {
      throw new Error("The production Stripe connector rejected an unexpected API destination.");
    }

    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    // The Stripe SDK requires an API-key string to construct requests. Do not
    // forward its placeholder Authorization header; Replit injects the saved
    // production connection credential at the connector proxy.
    headers.delete("authorization");
    return connectorFetch(input, { ...init, headers });
  };

  return new Stripe("replit-managed-connector", {
    timeout: 10_000,
    maxNetworkRetries: 0,
    httpClient: Stripe.createFetchHttpClient(fetchThroughConnector),
  });
}

export async function getStripeClient(): Promise<Stripe> {
  if (process.env.NODE_ENV === "production") {
    assertTapPassLiveEnvironment(process.env);
    return verifyTapPassLiveAccount(createProductionStripeClient());
  }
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
  const configuration = getTapPassBillingConfiguration();
  const webhookSecret = configuration.mode === "live"
    ? process.env.TENVO_TAPPASS_LIVE_WEBHOOK_SECRET
    : process.env.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET;
  const secretName = configuration.mode === "live"
    ? "TENVO_TAPPASS_LIVE_WEBHOOK_SECRET"
    : "TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET";
  if (!webhookSecret || !/^whsec_[A-Za-z0-9_]+$/.test(webhookSecret)) {
    throw new Error(`${secretName} is required for signed ${configuration.mode} webhooks.`);
  }
  const stripe = await getStripeClient();
  const event = await stripe.webhooks.constructEventAsync(payload, signature, webhookSecret);
  if (event.livemode !== (configuration.mode === "live")) {
    throw new Error(`Stripe event mode does not match TapPass ${configuration.mode} billing.`);
  }
  if (!event.account) {
    throw new Error("Stripe connected-account webhook is missing its account context.");
  }
  if (configuration.mode === "sandbox" &&
    event.account !== configuration.expectedConnectedAccountId) {
    throw new Error(`Stripe webhook is not from the selected connected ${configuration.mode} merchant.`);
  }
  return event;
}