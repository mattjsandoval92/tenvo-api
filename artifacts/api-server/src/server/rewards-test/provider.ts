// Separate client: never imports or falls back to tenant Square OAuth/live credentials.
export const SANDBOX_HOST = "https://connect.squareupsandbox.com";
export const SYNTHETIC_PHONE = "+12025550184"; // NANPA-reserved fictional 202-555-01xx.
export const TEST_SOURCE = "cnon:card-nonce-ok";
export type ProviderDiagnostic = {
  endpoint: string;
  method: "GET" | "POST";
  httpStatus: number;
  errorCount: number;
  errors: Array<{ category: string | null; code: string | null; field: string | null }>;
};
export class RewardsTestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 503,
    readonly definitiveFailure = false,
    readonly providerDiagnostic?: ProviderDiagnostic,
  ) { super(message); }
}
const providerEnum = (value: unknown) =>
  typeof value === "string" && /^[A-Z0-9_]{1,64}$/.test(value) ? value : null;
const providerField = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.[\]-]{0,127}$/.test(value) ? value : null;
function safeEndpoint(path: string) {
  if ([
    "/v2/merchants/me", "/v2/locations", "/v2/loyalty/programs/main",
    "/v2/loyalty/accounts", "/v2/loyalty/accounts/search", "/v2/loyalty/events/search",
    "/v2/loyalty/rewards", "/v2/orders", "/v2/payments",
  ].includes(path)) return path;
  if (/^\/v2\/loyalty\/accounts\/[^/]+\/accumulate$/.test(path)) return "/v2/loyalty/accounts/{id}/accumulate";
  if (/^\/v2\/loyalty\/accounts\/[^/]+$/.test(path)) return "/v2/loyalty/accounts/{id}";
  if (/^\/v2\/loyalty\/rewards\/[^/]+$/.test(path)) return "/v2/loyalty/rewards/{id}";
  if (/^\/v2\/orders\/[^/]+$/.test(path)) return "/v2/orders/{id}";
  if (/^\/v2\/payments\/[^/]+$/.test(path)) return "/v2/payments/{id}";
  return "/v2/[redacted]";
}
export function configuration() {
  const names = ["TENVO_REWARDS_TEST_SQUARE_SANDBOX_ACCESS_TOKEN", "TENVO_REWARDS_TEST_SQUARE_SANDBOX_MERCHANT_ID", "TENVO_REWARDS_TEST_SQUARE_SANDBOX_LOCATION_ID"];
  const missing = names.filter(key => !process.env[key]);
  if (process.env.TENVO_REWARDS_TEST_SQUARE_BASE_URL && process.env.TENVO_REWARDS_TEST_SQUARE_BASE_URL !== SANDBOX_HOST
    || process.env.TENVO_REWARDS_TEST_ENVIRONMENT && process.env.TENVO_REWARDS_TEST_ENVIRONMENT !== "sandbox")
    throw new RewardsTestError("SANDBOX_ONLY", "Only the Square sandbox host and environment are allowed.", 403);
  return { enabled: process.env.TENVO_REWARDS_TEST_ENABLED === "true", missing,
    merchantId: process.env.TENVO_REWARDS_TEST_SQUARE_SANDBOX_MERCHANT_ID!,
    locationId: process.env.TENVO_REWARDS_TEST_SQUARE_SANDBOX_LOCATION_ID! };
}
export function requireConfigured() {
  const c = configuration();
  if (!c.enabled) throw new RewardsTestError("TEST_SERVICE_DISABLED", "The synthetic rewards tester is disabled.", 503);
  if (c.missing.length) throw new RewardsTestError("TEST_SETUP_REQUIRED", "Dedicated Square sandbox configuration is incomplete.", 503);
  return c;
}
export async function square(path: string, body?: unknown): Promise<any> {
  requireConfigured();
  if (!/^\/v2\/[A-Za-z0-9/_-]+$/.test(path) || path.includes(".."))
    throw new RewardsTestError("SANDBOX_PATH_REJECTED", "Unsupported sandbox request.", 403);
  let response: Response;
  try {
    response = await fetch(SANDBOX_HOST + path, {
      method: body === undefined ? "GET" : "POST", redirect: "error",
      headers: { Authorization: `Bearer ${process.env.TENVO_REWARDS_TEST_SQUARE_SANDBOX_ACCESS_TOKEN}`, "Content-Type": "application/json", "Square-Version": "2026-09-16" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(12000),
    });
  } catch { throw new RewardsTestError("SQUARE_UNCERTAIN", "Square did not confirm the request. Retry the same operation, never a new purchase.", 502); }
  const parsed: any = await response.json().catch(() => undefined);
  // An unreadable success body must not look like Square's empty `{}` result.
  if (response.ok && (parsed === undefined || parsed === null || typeof parsed !== "object"))
    throw new RewardsTestError("SQUARE_UNCERTAIN", "Square did not confirm the request. Retry the same operation, never a new purchase.", 502);
  const data: any = parsed ?? {};
  if (!response.ok || data.errors?.length) {
    const auth = response.status === 401 || response.status === 403;
    const definitiveFailure = response.status >= 400 && response.status < 500
      && ![408, 425, 429].includes(response.status);
    const providerErrors = Array.isArray(data.errors) ? data.errors : [];
    const providerDiagnostic: ProviderDiagnostic = {
      endpoint: safeEndpoint(path),
      method: body === undefined ? "GET" : "POST",
      httpStatus: response.status,
      errorCount: providerErrors.length,
      errors: providerErrors.slice(0, 3).map((error: any) => ({
        category: providerEnum(error?.category),
        code: providerEnum(error?.code),
        field: providerField(error?.field),
      })),
    };
    // Never relay Square response bodies, customer details, headers or credentials.
    throw new RewardsTestError(auth ? "SANDBOX_CREDENTIAL_REJECTED" : "SQUARE_REQUEST_REJECTED",
      auth ? "Square sandbox rejected the dedicated credential. Production credentials are not accepted." :
        "Square did not confirm this sandbox action. Check setup, balance and tier eligibility; keep the same operation ID.",
      auth ? 503 : 502, definitiveFailure && !auth, providerDiagnostic);
  }
  return data;
}
export function providerId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,192}$/.test(value))
    throw new RewardsTestError("SQUARE_RESPONSE_INVALID", "Square returned an unsupported identifier.", 502);
  return value;
}
export async function verifySandbox() {
  const c = requireConfigured();
  const merchant = (await square("/v2/merchants/me")).merchant;
  if (merchant?.id !== c.merchantId) throw new RewardsTestError("SANDBOX_MERCHANT_MISMATCH", "The sandbox credential does not match the isolated test merchant.", 409);
  const locations = (await square("/v2/locations")).locations;
  const location = locations?.find((l: any) => l.id === c.locationId);
  if (!location || location.merchant_id !== c.merchantId || location.status !== "ACTIVE" || location.currency !== "USD")
    throw new RewardsTestError("SANDBOX_LOCATION_MISMATCH", "The configured synthetic sandbox location must be active, USD and owned by the test merchant.", 409);
  const program = (await square("/v2/loyalty/programs/main")).program;
  if (!program || program.status !== "ACTIVE" || !program.location_ids?.includes(c.locationId))
    throw new RewardsTestError("SANDBOX_PROGRAM_REQUIRED", "Configure an active Square sandbox Loyalty program for the test location.", 409);
  providerId(program.id);
  return { ...c, program };
}
export function verifyAccount(account: any, workspace: any) {
  if (!account || account.id !== workspace.account_id || account.program_id !== workspace.program_id
    || account.customer_id !== workspace.customer_id || account.mapping?.phone_number !== SYNTHETIC_PHONE
    || !Number.isSafeInteger(account.balance) || account.balance < 0 || !Number.isSafeInteger(account.lifetime_points) || account.lifetime_points < 0)
    throw new RewardsTestError("SYNTHETIC_ACCOUNT_MISMATCH", "Square could not verify the reserved synthetic loyalty account.", 409);
  return account;
}
