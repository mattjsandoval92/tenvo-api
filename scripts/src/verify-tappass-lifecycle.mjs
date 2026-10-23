#!/usr/bin/env node

import { createHmac, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = fileURLToPath(new URL("../../", import.meta.url));
const requireFromRoot = createRequire(path.join(workspaceRoot, "package.json"));
const StripeModule = requireFromRoot("stripe");
const Stripe = StripeModule.default ?? StripeModule;
const requireFromDb = createRequire(path.join(workspaceRoot, "lib/db/package.json"));
const { Client: PgClient } = requireFromDb("pg");

const PLATFORM_ACCOUNT = "acct_1UJmbgGR7kIBjgjs";
const CONNECTED_ACCOUNT = "acct_1UJmcvGR7keIHPVL";
const TENANT_SLUG = "hammer-burger";
// Disposable tenant/plan IDs change whenever the preview restarts.
let burgerPlanId;
const BURGER_PRICE = "price_1ULrg4GR7keIHPVLcszt5ok4";
const WEBHOOK_PATH = "/api/webhooks/stripe";
const POLL_MS = 2_000;
const TIMEOUT_MS = 90_000;
const RUN_ID = randomUUID();

const report = {
  script: "tappass-sandbox-lifecycle",
  mode: "explicit-test-account-only",
  tenantPublicCheck: "blocked",
  platformAccountCheck: "blocked",
  planMapping: "blocked",
  initialPaidActivation: "blocked",
  renewalPeriodAdvance: "blocked",
  periodEndCancellation: "blocked",
  renewalFailure: "blocked",
  duplicateReplay: "blocked",
  metadataRejection: "blocked",
  accountRejection: "blocked",
  badSignatureRejection: "blocked",
  zeroApplicationFees: "not-verified",
  cleanup: "not-needed",
  cleanupDetails: {
    subscriptionsCanceled: 0,
    customersDeleted: 0,
    testClocksDeleted: 0,
  },
  fixtures: [],
  firstInvoiceEvidence: "not-inspected",
  renewalInvoiceEvidence: "not-inspected",
  failureInvoiceEvidence: "not-inspected",
};

const created = { clocks: [], customers: [], subscriptions: [] };
let apiOrigin;
let tenantId;
let stage = "preflight";

class SafeVerificationError extends Error {}

function assert(condition, safeMessage) {
  if (!condition) throw new SafeVerificationError(safeMessage);
}

function environmentIsProduction() {
  return process.env.NODE_ENV === "production" ||
    process.env.REPLIT_DEPLOYMENT === "1";
}

async function api(pathname, { method = "GET", body, token, cookie, origin = false } = {}) {
  const headers = { "X-Tenant-Id": TENANT_SLUG };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = apiOrigin;
  let response;
  try {
    response = await fetch(`${apiOrigin}/api${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
  } catch {
    throw new Error(`API request failed at ${stage}.`);
  }
  let data;
  try {
    data = response.status === 204 ? null : await response.json();
  } catch {
    throw new Error(`API response was invalid at ${stage}.`);
  }
  return { response, data };
}

async function assertCurrentPreviewDatabase() {
  let listing;
  try {
    listing = execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" });
  } catch {
    throw new Error("Could not identify the isolated preview process.");
  }
  const pids = listing.split(/\r?\n/).flatMap((line) => {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    return match && (match[2].includes("./dist/index.mjs") || match[2].includes("./src/e2e-only.ts")) ? [match[1]] : [];
  });
  const matches = [];
  for (const pid of pids) {
    let processCwd;
    try {
      processCwd = readlinkSync(`/proc/${pid}/cwd`);
    } catch {
      continue;
    }
    if (path.resolve(processCwd) !== path.resolve(workspaceRoot, "artifacts/api-server")) continue;
    let rawEnvironment;
    try {
      rawEnvironment = readFileSync(`/proc/${pid}/environ`);
    } catch {
      continue;
    }
    const prefix = Buffer.from("DATABASE_URL=");
    let databaseUrl;
    for (const entry of rawEnvironment.toString("utf8").split("\0")) {
      if (entry.startsWith("DATABASE_URL=")) {
        databaseUrl = entry.slice(prefix.length);
        break;
      }
    }
    if (databaseUrl) matches.push(databaseUrl);
  }
  assert(new Set(matches).size === 1, "Could not uniquely identify the isolated preview database.");
  const databaseUrl = matches[0];
  let parsed;
  try { parsed = new URL(databaseUrl); } catch {
    throw new Error("Isolated preview database URL was invalid.");
  }
  assert(parsed.protocol === "postgres:" || parsed.protocol === "postgresql:",
    "Isolated preview database protocol was invalid.");
  const databaseName = decodeURIComponent(parsed.pathname.slice(1));
  assert(/^tenvo_club_test_[a-f0-9]+$/i.test(databaseName),
    "Refusing a preview database outside the disposable tenvo_club_test_ namespace.");
  const client = new PgClient({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
  try {
    await client.connect();
    const result = await client.query(
      "SELECT id, name FROM tenants WHERE slug = $1 LIMIT 1",
      [TENANT_SLUG],
    );
    assert(result.rows[0]?.name === "Isolated Hammer Club",
      "Isolated database did not contain the expected synthetic Hammer tenant.");
    return result.rows[0].id;
  } finally {
    await client.end().catch(() => {});
  }
}

function assertHttp(result, expected, label) {
  assert(result.response.status === expected, `${label} returned HTTP ${result.response.status}.`);
}

function stripeOptions() {
  return { stripeAccount: CONNECTED_ACCOUNT };
}

function assertTestMode(object, label) {
  assert(object && object.livemode === false, `${label} was not verified in test mode.`);
}

async function makeMember(label) {
  stage = `synthetic ${label} member authentication`;
  const email = `tappass-${label}-${randomUUID()}@example.test`;
  const requested = await api("/auth/request-code", {
    method: "POST",
    body: { email },
  });
  assertHttp(requested, 200, "Synthetic email-code request");
  assert(requested.data?.status === "ok" && /^\d{6}$/.test(requested.data?.code ?? ""),
    "Synthetic email-code echo was unavailable.");
  const verified = await api("/auth/verify-code", {
    method: "POST",
    body: { email, code: requested.data.code, deviceLabel: "TapPass lifecycle verification" },
  });
  assertHttp(verified, 200, "Synthetic member verification");
  assert(typeof verified.data?.token === "string" && typeof verified.data?.member?.id === "string",
    "Synthetic member authentication did not return an identity.");
  return { id: verified.data.member.id, token: verified.data.token };
}

async function membershipFor(member) {
  const result = await api("/me/membership", { token: member.token });
  assertHttp(result, 200, "Authenticated membership lookup");
  return result.data?.membership ?? null;
}

async function waitFor(check, description, timeout = TIMEOUT_MS) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new SafeVerificationError(`${description} did not reach its expected state within 90 seconds.`);
}

async function waitForClock(clockId) {
  return waitFor(async () => {
    const clock = await stripe.testHelpers.testClocks.retrieve(clockId, {}, stripeOptions());
    assertTestMode(clock, "Test clock");
    if (clock.status === "ready") return clock;
    if (clock.status === "internal_failure") throw new SafeVerificationError("Stripe test clock failed.");
    return null;
  }, "Stripe test clock readiness");
}

async function advanceClock(clockId, timestamp) {
  await stripe.testHelpers.testClocks.advance(clockId, { frozen_time: timestamp }, stripeOptions());
  return waitForClock(clockId);
}

function subscriptionPeriodEnd(subscription) {
  const item = subscription.items?.data?.[0];
  const end = item?.current_period_end ?? subscription.current_period_end;
  assert(Number.isInteger(end) && end > 0, "Subscription period end was unavailable.");
  return end;
}

async function createClockCustomer(member, suffix, paymentMethodId = "pm_card_visa") {
  stage = `${suffix} test-clock creation`;
  const clock = await stripe.testHelpers.testClocks.create(
    { frozen_time: Math.floor(Date.now() / 1000) - 10, name: `TapPass lifecycle ${RUN_ID} ${suffix}` },
    stripeOptions(),
  );
  created.clocks.push(clock.id);
  assertTestMode(clock, "Test clock");
  stage = `${suffix} test-clock readiness`;
  await waitForClock(clock.id);

  stage = `${suffix} synthetic customer creation`;
  const customer = await stripe.customers.create({
    test_clock: clock.id,
    email: `tappass-${suffix}-${randomUUID()}@example.test`,
    metadata: { tenantId, memberId: member.id, purpose: "sandbox-lifecycle-verification", runId: RUN_ID },
  }, stripeOptions());
  created.customers.push(customer.id);
  assertTestMode(customer, "Customer");
  report.fixtures.push({ memberId: member.id, customerId: customer.id, status: "created" });

  stage = `${suffix} test payment-method retrieval`;
  const paymentMethod = await stripe.paymentMethods.retrieve(paymentMethodId, {}, stripeOptions());
  assertTestMode(paymentMethod, "Payment method");
  stage = `${suffix} test payment-method attachment`;
  await stripe.paymentMethods.attach(paymentMethod.id, { customer: customer.id }, stripeOptions());
  return { clock, customer, paymentMethod };
}

async function createSubscription(customer, paymentMethodId, member, planId) {
  stage = "synthetic subscription creation";
  const subscription = await stripe.subscriptions.create({
    customer: customer.id,
    items: [{ price: BURGER_PRICE, quantity: 1 }],
    default_payment_method: paymentMethodId,
    payment_behavior: "error_if_incomplete",
    metadata: { tenantId, memberId: member.id, planId },
    expand: ["latest_invoice"],
  }, stripeOptions());
  created.subscriptions.push(subscription.id);
  assertTestMode(subscription, "Subscription");
  const fixture = report.fixtures.find((item) => item.customerId === customer.id);
  if (fixture) {
    fixture.subscriptionId = subscription.id;
    fixture.status = subscription.status;
  }
  assert(subscription.metadata?.tenantId === tenantId &&
    subscription.metadata?.memberId === member.id &&
    subscription.metadata?.planId === planId,
  "Subscription metadata did not match the synthetic tenant, member, and plan.");
  assert(subscription.application_fee_percent == null,
    "Subscription unexpectedly included an application fee.");
  const latestInvoice = subscription.latest_invoice;
  assert(!latestInvoice || typeof latestInvoice === "string" ||
    latestInvoice.application_fee_amount == null,
  "Subscription invoice unexpectedly included an application fee.");
  return subscription;
}

async function paidMembership(member, subscriptionId) {
  return waitFor(async () => {
    const membership = await membershipFor(member);
    if (membership?.external_subscription_id === subscriptionId &&
        membership.status === "active" &&
        new Date(membership.current_period_end).getTime() > Date.now()) {
      return membership;
    }
    return null;
  }, "Automatic Stripe invoice.paid membership activation");
}

async function currentMembershipStatus(member, subscriptionId, expected) {
  return waitFor(async () => {
    const membership = await membershipFor(member);
    if (membership?.external_subscription_id === subscriptionId &&
        membership.status === expected) return membership;
    return null;
  }, `Membership status ${expected}`);
}

async function signPayload(payload, secret) {
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

async function postSignedEvent(event, secret, signatureOverride) {
  const payload = JSON.stringify(event);
  const signature = signatureOverride ?? await signPayload(payload, secret);
  const response = await fetch(`${apiOrigin}${WEBHOOK_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Stripe-Signature": signature },
    body: payload,
  });
  let body = {};
  try { body = await response.json(); } catch {}
  return { status: response.status, duplicate: body?.duplicate === true };
}

async function cleanupResources() {
  let clean = true;
  for (const subscriptionId of [...created.subscriptions].reverse()) {
    try {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId, {}, stripeOptions());
      if (subscription.status !== "canceled") {
        await stripe.subscriptions.cancel(subscriptionId, {}, stripeOptions());
      }
      const verified = await stripe.subscriptions.retrieve(subscriptionId, {}, stripeOptions());
      assert(verified.status === "canceled", "Created subscription remained active after cleanup.");
      report.cleanupDetails.subscriptionsCanceled += 1;
    } catch {
      clean = false;
    }
  }
  for (const customerId of [...created.customers].reverse()) {
    try {
      const deleted = await stripe.customers.del(customerId, {}, stripeOptions());
      assert(deleted.deleted === true, "Created customer deletion was not confirmed.");
      report.cleanupDetails.customersDeleted += 1;
    } catch {
      clean = false;
    }
  }
  for (const clockId of [...created.clocks].reverse()) {
    try {
      const clock = await stripe.testHelpers.testClocks.retrieve(clockId, {}, stripeOptions());
      if (clock.status === "ready") {
        const deleted = await stripe.testHelpers.testClocks.del(clockId, {}, stripeOptions());
        assert(deleted.deleted === true, "Created test-clock deletion was not confirmed.");
        report.cleanupDetails.testClocksDeleted += 1;
      } else {
        clean = false;
      }
    } catch {
      clean = false;
    }
  }
  report.cleanup = clean ? "passed" : "incomplete";
}

async function inspectFirstInvoiceDelivery(customerId, member) {
  const events = await stripe.events.list({ type: "invoice.paid", limit: 100 }, stripeOptions());
  const matching = events.data.find((event) => {
    const invoice = event.data?.object;
    const invoiceCustomer = typeof invoice?.customer === "string"
      ? invoice.customer
      : invoice?.customer?.id;
    return invoiceCustomer === customerId && event.account === CONNECTED_ACCOUNT && event.livemode === false;
  });
  const membership = await membershipFor(member).catch(() => null);
  if (!matching) {
    report.firstInvoiceEvidence = {
      stripeInvoicePaidEvent: "not-found",
      applicationMembershipStatus: membership?.status ?? "none",
    };
    return;
  }
  const event = await stripe.events.retrieve(matching.id, {}, stripeOptions());
  report.firstInvoiceEvidence = {
    stripeInvoicePaidEvent: event.id,
    eventType: event.type,
    eventTestMode: event.livemode === false,
    eventAccount: event.account,
    pendingWebhookDeliveries: event.pending_webhooks,
    applicationMembershipStatus: membership?.status ?? "none",
  };
}

async function invoiceEvidence(type, customerId) {
  const events = await stripe.events.list({ type, limit: 100 }, stripeOptions());
  const event = events.data.find((candidate) => {
    const invoice = candidate.data?.object;
    const eventCustomer = typeof invoice?.customer === "string"
      ? invoice.customer
      : invoice?.customer?.id;
    return eventCustomer === customerId &&
      candidate.account === CONNECTED_ACCOUNT &&
      candidate.livemode === false;
  });
  if (!event) return { stripeEvent: "not-found" };
  const retrieved = await stripe.events.retrieve(event.id, {}, stripeOptions());
  const invoice = event.data.object;
  return {
    stripeEventId: retrieved.id,
    eventType: retrieved.type,
    account: retrieved.account,
    testMode: retrieved.livemode === false,
    pendingWebhookDeliveries: retrieved.pending_webhooks,
    invoiceId: invoice.id,
    invoiceStatus: invoice.status,
    autoAdvance: invoice.auto_advance,
    attemptCount: invoice.attempt_count,
    finalizedAt: invoice.status_transitions?.finalized_at ?? null,
    paidAt: invoice.status_transitions?.paid_at ?? null,
    applicationFeeAmount: invoice.application_fee_amount ?? 0,
  };
}

async function inspectRenewalInvoice(customerId, clockId) {
  let page = await stripe.invoices.list({ customer: customerId, limit: 100 }, stripeOptions());
  let invoice = page.data.find((candidate) =>
    candidate.billing_reason === "subscription_cycle" &&
    candidate.status !== "paid" &&
    candidate.status !== "void" &&
    candidate.status !== "uncollectible",
  );
  if (!invoice) return null;
  assertTestMode(invoice, "Renewal invoice");
  const evidence = {
    invoiceId: invoice.id,
    status: invoice.status,
    autoAdvance: invoice.auto_advance,
    attemptCount: invoice.attempt_count,
    finalizedAt: invoice.status_transitions?.finalized_at ?? null,
    paidAt: invoice.status_transitions?.paid_at ?? null,
    applicationFeeAmount: invoice.application_fee_amount ?? 0,
  };
  // Test Clock invoices can remain draft until the simulated automatic
  // finalization delay passes. Advancing one simulated hour preserves real
  // Stripe collection and webhook behavior; this never pays an invoice itself.
  for (let attempt = 0; invoice.status === "draft" && attempt < 3; attempt += 1) {
    assert(invoice.auto_advance !== false, "Renewal invoice automatic finalization was disabled.");
    const clock = await stripe.testHelpers.testClocks.retrieve(clockId, {}, stripeOptions());
    await advanceClock(clockId, clock.frozen_time + 3_600);
    page = await stripe.invoices.list({ customer: customerId, limit: 100 }, stripeOptions());
    invoice = page.data.find((candidate) => candidate.id === evidence.invoiceId);
    assert(invoice, "Renewal invoice disappeared during automatic finalization.");
    assertTestMode(invoice, "Renewal invoice");
  }
  evidence.statusAfterFinalizationWindow = invoice.status;
  evidence.autoAdvanceAfter = invoice.auto_advance;
  evidence.attemptCountAfter = invoice.attempt_count;
  evidence.finalizedAtAfter = invoice.status_transitions?.finalized_at ?? null;
  evidence.paidAtAfter = invoice.status_transitions?.paid_at ?? null;
  return evidence;
}

let stripe;
let failure;
let currentMember;

try {
  assert(!environmentIsProduction(), "Production environment refused.");
  assert(/^https:\/\/[A-Za-z0-9.-]+$/.test(`https://${process.env.REPLIT_DEV_DOMAIN ?? ""}`) &&
    Boolean(process.env.REPLIT_DEV_DOMAIN), "REPLIT_DEV_DOMAIN is required.");
  assert(/^(sk|rk)_test_[A-Za-z0-9_]+$/.test(process.env.TENVO_TAPPASS_SANDBOX_SECRET_KEY ?? ""),
    "Explicit TapPass test secret key is required.");
  assert(/^whsec_[A-Za-z0-9_]+$/.test(process.env.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET ?? ""),
    "Explicit TapPass webhook secret is required.");
  apiOrigin = `https://${process.env.REPLIT_DEV_DOMAIN}`;
  const webhookSecret = process.env.TENVO_TAPPASS_SANDBOX_WEBHOOK_SECRET;

  stage = "public tenant pre-write check";
  const publicTenant = await fetch(`${apiOrigin}/api/tenant/${TENANT_SLUG}`);
  assert(publicTenant.ok, `Public Hammer tenant check returned HTTP ${publicTenant.status}.`);
  const publicConfig = await publicTenant.json();
  assert(JSON.stringify(publicConfig).includes("Isolated Hammer Club"),
    "Public Hammer tenant did not contain Isolated Hammer Club.");
  report.tenantPublicCheck = "passed";

  stage = "isolated disposable database verification";
  tenantId = await assertCurrentPreviewDatabase();

  stage = "Stripe platform account preflight";
  stripe = new Stripe(process.env.TENVO_TAPPASS_SANDBOX_SECRET_KEY, {
    timeout: 10_000,
    maxNetworkRetries: 0,
  });
  const platform = await stripe.accounts.retrieve(null);
  assert(platform.id === PLATFORM_ACCOUNT, "Stripe platform account did not match the approved sandbox.");
  report.platformAccountCheck = "passed";

  stage = "synthetic owner authentication";
  const login = await api("/staff/login", {
    method: "POST",
    body: { email: "club-owner@example.test", password: "Synthetic-Club-Test-Only-2026" },
  });
  assertHttp(login, 200, "Synthetic owner login");
  const setCookie = login.response.headers.get("set-cookie");
  assert(typeof setCookie === "string" && setCookie.includes("="), "Synthetic owner session was unavailable.");
  const staffCookie = setCookie.split(";")[0];
  const staffContext = await api("/staff/me", { cookie: staffCookie });
  assertHttp(staffContext, 200, "Synthetic owner context lookup");
  const ownerTenantId = staffContext.data?.tenantId;
  assert(typeof ownerTenantId === "string" && ownerTenantId === tenantId,
    "Synthetic Hammer tenant UUID was unavailable.");
  assert(staffContext.data?.tenantSlug === TENANT_SLUG, "Authenticated owner belonged to another tenant.");

  stage = "owner billing link and approved price mapping";
  const connect = await api("/admin/stripe/connect", {
    method: "POST",
    body: {},
    cookie: staffCookie,
    origin: true,
  });
  assertHttp(connect, 200, "Owner TapPass test account link");
  assert(connect.data?.accountId === CONNECTED_ACCOUNT, "Owner API linked an unexpected Stripe account.");
  const catalog = await api("/admin/stripe/club-prices", { cookie: staffCookie });
  assertHttp(catalog, 200, "Owner approved-price catalog");
  const requiredPlans = [
    { name: "Burger Club (Paid)", price: BURGER_PRICE },
    { name: "Mug Club (Paid)" },
    { name: "Hammer Head VIP (Paid)" },
  ];
  for (const plan of requiredPlans) {
    const item = catalog.data?.plans?.find((candidate) => candidate.name === plan.name);
    assert(typeof item?.planId === "string" && item.planId.length > 0,
      `Owner API did not find expected ${plan.name} template.`);
    if (plan.name === "Burger Club (Paid)") burgerPlanId = item.planId;
    const priceId = plan.price ?? item.prices?.[0]?.id;
    assert(typeof priceId === "string" && item.prices?.some((candidate) => candidate.id === priceId),
      `Owner API did not verify an existing price for ${plan.name}.`);
    if (item.mappedPriceId !== priceId) {
      const mapped = await api("/admin/stripe/club-prices/map", {
        method: "POST",
        body: { planId: item.planId, priceId },
        cookie: staffCookie,
        origin: true,
      });
      assertHttp(mapped, 200, `Owner mapping for ${plan.name}`);
      assert(mapped.data?.planId === item.planId && mapped.data?.stripePriceId === priceId,
        `Owner API did not persist the approved ${plan.name} mapping.`);
    }
  }
  report.planMapping = "passed";

  stage = "first paid member authentication";
  const successMember = await makeMember("paid");
  currentMember = successMember;
  stage = "first paid clock and customer setup";
  const successFixture = await createClockCustomer(successMember, "paid");
  const paidSubscription = await createSubscription(successFixture.customer,
    successFixture.paymentMethod.id, successMember, burgerPlanId);
  stage = "automatic first invoice.paid webhook and activation";
  const initialMembership = await paidMembership(successMember, paidSubscription.id);
  assert(initialMembership.stripe_account_id === CONNECTED_ACCOUNT,
    "Activated membership was associated with an unexpected Stripe account.");
  report.initialPaidActivation = "passed";
  report.zeroApplicationFees = "passed";
  report.firstInvoiceEvidence = await invoiceEvidence("invoice.paid", successFixture.customer.id);
  const paidFixture = report.fixtures.find((item) => item.customerId === successFixture.customer.id);
  if (paidFixture) paidFixture.status = initialMembership.status;

  stage = "paid renewal period advance";
  const firstEnd = new Date(initialMembership.current_period_end).getTime();
  const renewalClock = await advanceClock(successFixture.clock.id,
    Math.floor(firstEnd / 1000) + 2);
  assert(renewalClock.status === "ready", "Renewal test clock did not become ready.");
  stage = "automatic renewal invoice finalization";
  report.renewalInvoiceEvidence = await inspectRenewalInvoice(
    successFixture.customer.id,
    successFixture.clock.id,
  );
  assert(report.renewalInvoiceEvidence, "Stripe did not create a renewal invoice on the test clock.");
  stage = "automatic renewal invoice.paid membership update";
  const afterRenewal = await waitFor(async () => {
    const membership = await membershipFor(successMember);
    if (membership?.external_subscription_id === paidSubscription.id &&
        membership.status === "active" &&
        new Date(membership.current_period_end).getTime() > firstEnd) return membership;
    return null;
  }, "Automatic Stripe renewal invoice.paid period advance");
  report.renewalPeriodAdvance = "passed";
  report.renewalInvoiceEvidence.appMembershipPeriodEnd = afterRenewal.current_period_end;
  report.renewalInvoiceEvidence.paidEvent = await invoiceEvidence(
    "invoice.paid",
    successFixture.customer.id,
  );

  stage = "authenticated end-period cancellation";
  const cancel = await api("/memberships/cancel", {
    method: "POST",
    body: {},
    token: successMember.token,
  });
  assertHttp(cancel, 200, "Authenticated period-end cancellation");
  assert(cancel.data?.status === "active" && cancel.data?.cancelAtPeriodEnd === true,
    "Cancellation did not preserve active coverage through period end.");
  const cancelMembership = await waitFor(async () => {
    const membership = await membershipFor(successMember);
    return membership?.external_subscription_id === paidSubscription.id &&
      membership.status === "active" && membership.cancel_at_period_end === true
      ? membership : null;
  }, "Active membership with scheduled cancellation");
  const canceledEnd = new Date(cancelMembership.current_period_end).getTime();
  await advanceClock(successFixture.clock.id, Math.floor(canceledEnd / 1000) + 2);
  const canceledMembership = await currentMembershipStatus(successMember, paidSubscription.id, "canceled");
  assert(canceledMembership.cancel_at_period_end === true ||
    canceledMembership.cancel_at_period_end === false,
  "Canceled membership status was unavailable.");
  report.periodEndCancellation = "passed";

  stage = "renewal payment failure";
  const failureMember = await makeMember("failed-renewal");
  currentMember = failureMember;
  const failureFixture = await createClockCustomer(failureMember, "failed-renewal");
  const failureSubscription = await createSubscription(failureFixture.customer,
    failureFixture.paymentMethod.id, failureMember, burgerPlanId);
  const failureInitial = await paidMembership(failureMember, failureSubscription.id);
  const declineMethod = await stripe.paymentMethods.retrieve("pm_card_chargeCustomerFail", {}, stripeOptions());
  assertTestMode(declineMethod, "Renewal-failure payment method");
  await stripe.paymentMethods.attach(declineMethod.id,
    { customer: failureFixture.customer.id }, stripeOptions());
  const firstFailureEnd = new Date(failureInitial.current_period_end).getTime();
  await stripe.subscriptions.update(failureSubscription.id, {
    default_payment_method: declineMethod.id,
  }, stripeOptions());
  await advanceClock(failureFixture.clock.id, Math.floor(firstFailureEnd / 1000) + 2);
  stage = "failed renewal invoice finalization";
  report.failureInvoiceEvidence = await inspectRenewalInvoice(
    failureFixture.customer.id,
    failureFixture.clock.id,
  );
  stage = "automatic invoice.payment_failed membership update";
  const failedMembership = await waitFor(async () => {
    const membership = await membershipFor(failureMember);
    if (membership?.external_subscription_id === failureSubscription.id &&
        ["past_due", "unpaid", "canceled"].includes(membership.status)) return membership;
    return null;
  }, "Automatic Stripe invoice.payment_failed membership ineligibility");
  assert(failedMembership.status !== "active", "Failed renewal remained eligible.");
  report.renewalFailure = "passed";
  report.failureInvoiceEvidence.appMembershipStatus = failedMembership.status;
  report.failureInvoiceEvidence.failedEvent = await invoiceEvidence(
    "invoice.payment_failed",
    failureFixture.customer.id,
  );
  const failureFixtureReport = report.fixtures.find((item) => item.customerId === failureFixture.customer.id);
  if (failureFixtureReport) {
    failureFixtureReport.subscriptionId = failureSubscription.id;
    failureFixtureReport.status = failedMembership.status;
  }

  stage = "real event replay and signed negative cases";
  const selectedSubscriptionId = paidSubscription.id;
  const listedEvents = await stripe.events.list(
    { type: "customer.subscription.updated", limit: 100 },
    stripeOptions(),
  );
  const realEventSummary = listedEvents.data.find((event) =>
    event.data?.object?.id === selectedSubscriptionId &&
    event.account === CONNECTED_ACCOUNT &&
    event.livemode === false,
  );
  assert(realEventSummary, "No real connected-account subscription update event was available for replay.");
  const realEvent = await stripe.events.retrieve(realEventSummary.id, {}, stripeOptions());
  assert(realEvent.id === realEventSummary.id && realEvent.account === CONNECTED_ACCOUNT,
    "Retrieved replay event did not match the selected connected test account.");
  assertTestMode(realEvent, "Retrieved Stripe event");

  const replayOne = await postSignedEvent(realEvent, webhookSecret);
  const replayTwo = await postSignedEvent(realEvent, webhookSecret);
  assert(replayOne.status === 200 && replayOne.duplicate &&
    replayTwo.status === 200 && replayTwo.duplicate,
  "Signed exact-event duplicate replay was not recognized as duplicate.");
  report.duplicateReplay = "passed-re-signed-real-event";

  const changedMetadata = structuredClone(realEvent);
  changedMetadata.id = `evt_sandbox_reject_${randomUUID().replaceAll("-", "")}`;
  changedMetadata.data.object.metadata = {
    ...changedMetadata.data.object.metadata,
    tenantId: "00000000-0000-4000-8000-000000000001",
  };
  const metadataResult = await postSignedEvent(changedMetadata, webhookSecret);
  assert(metadataResult.status === 500, "Modified-metadata signed event was not rejected.");
  report.metadataRejection = "passed-forged-signed-fixture";

  const changedAccount = structuredClone(realEvent);
  changedAccount.account = PLATFORM_ACCOUNT;
  const accountResult = await postSignedEvent(changedAccount, webhookSecret);
  assert(accountResult.status === 400, "Wrong-account signed event was not rejected.");
  report.accountRejection = "passed-forged-signed-fixture";

  const badSignature = await postSignedEvent(realEvent, webhookSecret, "t=1,v1=invalid");
  assert(badSignature.status === 400, "Invalid webhook signature was not rejected.");
  report.badSignatureRejection = "passed";
} catch (error) {
  // Never emit provider messages, response bodies, credentials, or session values.
  failure = `Verification blocked during ${stage}.`;
  const type = error && typeof error === "object" && typeof error.type === "string"
    ? error.type
    : error instanceof Error ? error.name : undefined;
  const statusCode = error && typeof error === "object" &&
    Number.isInteger(error.statusCode) ? error.statusCode : undefined;
  const code = error && typeof error === "object" &&
    typeof error.code === "string" ? error.code : undefined;
  const param = error && typeof error === "object" &&
    typeof error.param === "string" ? error.param : undefined;
  report.safeError = Object.fromEntries(
    Object.entries({ type, statusCode, code, param }).filter(([, value]) => value !== undefined),
  );
  if (error instanceof SafeVerificationError) {
    report.safeError.localMessage = error.message;
  }
  const activeFixture = report.fixtures.find((item) => item.customerId);
  if (stage === "automatic first invoice.paid webhook and activation" && activeFixture) {
    try {
      await inspectFirstInvoiceDelivery(activeFixture.customerId, currentMember);
    } catch {
      report.firstInvoiceEvidence = "safe Stripe event inspection was unavailable";
    }
  }
} finally {
  if (stripe && (created.clocks.length || created.customers.length || created.subscriptions.length)) {
    await cleanupResources();
  } else if (!created.clocks.length && !created.customers.length && !created.subscriptions.length) {
    report.cleanup = "not-needed";
  }
}

report.result = failure ? "blocked" : "passed";
if (failure) report.failure = failure;
console.log(JSON.stringify(report));
if (failure || report.cleanup === "incomplete") process.exitCode = 1;