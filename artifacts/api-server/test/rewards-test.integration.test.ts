import { createHash, createHmac, randomUUID } from "node:crypto";
import { get as httpGet } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { pool } from "@workspace/db";
import app from "../src/app";
import { baseUrls } from "../src/config/base-urls";
import { seedSynthetic } from "../src/cbt/synthetic";
import { createPairing, digest, pairingDigest, WORKSPACE_KEY, withWorkspaceLock } from "../src/server/rewards-test/store";

describe.runIf(process.env.REWARDS_TEST_DATABASE === "true")("synthetic Square rewards sandbox isolation (disposable database only)", () => {
  const route = "/api/rewards-test/v1";
  const adminRoute = "/api/admin/rewards-test";
  let merchantId = "synthetic-sandbox-merchant";
  let locationId = "synthetic-sandbox-location";
  let programId = "synthetic-sandbox-program";
  const tierId = "synthetic-sandbox-tier";
  let accountId = "synthetic-loyalty-account";
  const webhookUrl = "https://rewards-webhook.example/api/webhooks/square/sandbox";
  const webhookKey = "synthetic-webhook-test-key";
  let customerId = "synthetic-customer";
  const sandboxOrigin = () => `http://127.0.0.1:${(platform as any).app.address().port}`;
  let platform: ReturnType<typeof request.agent>;
  let owner: ReturnType<typeof request.agent>;
  let fixture: Awaited<ReturnType<typeof seedSynthetic>>;
  let routeRegressionTenantId = "";
  let deviceToken = "";
  let devices: Array<{ deviceId: string; codeHash: string }> = [];
  let currentBalance = 0;
  let lifetimePoints = 0;
  let orders = new Map<string, any>();
  let payments = new Map<string, any>();
  let rewards = new Map<string, any>();
  let paymentKeys = new Map<string, any>();
  let rewardKeys = new Map<string, any>();
  let earnedKeys = new Set<string>();
  let pointsEvents: any[] = [];
  let loseNextPaymentResponse = false;
  let rejectNextOrder = false;
  let rejectNextAccount = false;
  let existingSyntheticAccountCount = 0;
  let syntheticSearchCursor = false;
  let syntheticSearchUnreadable = false;
  const accountCreationKeys: string[] = [];
  let paymentCreateCount = 0;
  const fetchMock = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.origin !== "https://connect.squareupsandbox.com") throw new Error("Only the fixed Square sandbox host is allowed.");
    const payload = typeof init.body === "string" ? JSON.parse(init.body) : {};
    if (url.pathname === "/v2/merchants/me") return new Response(JSON.stringify({ merchant: { id: merchantId } }));
    if (url.pathname === "/v2/locations") return new Response(JSON.stringify({ locations: [{ id: locationId, merchant_id: merchantId, status: "ACTIVE", currency: "USD" }] }));
    if (url.pathname === "/v2/loyalty/programs/main") return new Response(JSON.stringify({ program: {
      id: programId, status: "ACTIVE", location_ids: [locationId],
      reward_tiers: [{ id: tierId, name: "10% off test sale", points: 10 }],
      accrual_rules: [{ accrual_type: "SPEND", points: 1 }],
    } }));
    if (url.pathname === "/v2/loyalty/accounts/search" && init.method === "POST")
      // Like real Square, an empty result omits loyalty_accounts entirely (`{}`).
      return new Response(syntheticSearchUnreadable ? "<html>proxy</html>" : JSON.stringify({
        ...(existingSyntheticAccountCount ? { loyalty_accounts: Array.from({ length: existingSyntheticAccountCount }, () => ({
          id: accountId, program_id: programId, customer_id: customerId,
          mapping: { phone_number: "+12025550184" },
        })) } : {}),
        ...(syntheticSearchCursor ? { cursor: "synthetic-next-page" } : {}),
      }));
    if (url.pathname === "/v2/loyalty/accounts" && init.method === "POST") {
      accountCreationKeys.push(payload.idempotency_key);
      if (rejectNextAccount) {
        rejectNextAccount = false;
        return new Response(JSON.stringify({ errors: [{
          category: "INVALID_REQUEST_ERROR",
          code: "BAD_REQUEST",
          field: "loyalty_account.mapping.phone_number",
          detail: "Synthetic response includes a reserved phone and SYNTHETIC_SECRET_SENTINEL; neither may be logged.",
        }] }), { status: 400 });
      }
      return new Response(JSON.stringify({ loyalty_account: { id: accountId, program_id: programId,
        customer_id: customerId, mapping: { phone_number: "+12025550184" }, balance: currentBalance, lifetime_points: lifetimePoints } }));
    }
    if (url.pathname === `/v2/loyalty/accounts/${accountId}` && init.method === "GET")
      return new Response(JSON.stringify({ loyalty_account: { id: accountId, program_id: programId, customer_id: customerId,
        mapping: { phone_number: "+12025550184" }, balance: currentBalance, lifetime_points: lifetimePoints } }));
    if (url.pathname === "/v2/loyalty/events/search")
      return new Response(JSON.stringify({ events: pointsEvents }));
    if (url.pathname === "/v2/orders" && init.method === "POST") {
      if (rejectNextOrder) {
        rejectNextOrder = false;
        return new Response(JSON.stringify({ errors: [{ code: "BAD_REQUEST", field: "order.reference_id" }] }), { status: 400 });
      }
      if (typeof payload.order.reference_id !== "string" || payload.order.reference_id.length > 40)
        return new Response(JSON.stringify({ errors: [{ code: "BAD_REQUEST", field: "order.reference_id" }] }), { status: 400 });
      const id = "synthetic-order-" + randomUUID();
      const amount = payload.order.line_items[0].base_price_money.amount;
      const order = { id, location_id: locationId, customer_id: customerId, state: "OPEN",
        total_money: { amount, currency: "USD" }, net_amount_due_money: { amount, currency: "USD" } };
      orders.set(id, order);
      return new Response(JSON.stringify({ order }));
    }
    const rewardMatch = url.pathname.match(/^\/v2\/loyalty\/rewards\/([A-Za-z0-9_-]+)$/);
    if (rewardMatch && init.method === "GET")
      return new Response(JSON.stringify({ reward: rewards.get(rewardMatch[1]) }));
    const accountEarn = url.pathname.match(/^\/v2\/loyalty\/accounts\/([A-Za-z0-9_-]+)\/accumulate$/);
    if (accountEarn && init.method === "POST") {
      const key = payload.idempotency_key;
      let events = pointsEvents.filter(e => e.idempotency_key === key);
      if (!earnedKeys.has(key)) {
        earnedKeys.add(key);
        const order = orders.get(payload.accumulate_points.order_id);
        const points = Math.floor((order.total_money.amount * (order.total_money.currency === "USD" ? 1 : 0)) / 100);
        if (points > 0) { currentBalance += points; lifetimePoints += points; }
        events = points > 0 ? [{ id: "synthetic-event-" + randomUUID(), type: "ACCUMULATE_POINTS",
          accumulate_points: { points }, created_at: new Date().toISOString(), idempotency_key: key }] : [];
        pointsEvents.push(...events);
      }
      return new Response(JSON.stringify({ events }));
    }
    if (url.pathname === "/v2/loyalty/rewards" && init.method === "POST") {
      const key = payload.idempotency_key;
      let reward = rewardKeys.get(key);
      if (!reward) {
        const order = orders.get(payload.reward.order_id);
        const discount = Math.floor(order.total_money.amount / 10);
        order.total_money.amount -= discount;
        order.net_amount_due_money.amount -= discount;
        reward = { id: "synthetic-reward-" + randomUUID(), loyalty_account_id: accountId,
          order_id: order.id, reward_tier_id: tierId, status: "ISSUED" };
        rewardKeys.set(key, reward); rewards.set(reward.id, reward);
        currentBalance -= 10;
      }
      return new Response(JSON.stringify({ reward }));
    }
    if (url.pathname === "/v2/payments" && init.method === "POST") {
      paymentCreateCount++;
      let payment = paymentKeys.get(payload.idempotency_key);
      if (!payment) {
        const order = orders.get(payload.order_id);
        if (!order || payload.source_id !== "cnon:card-nonce-ok" || payload.location_id !== locationId
          || payload.amount_money.amount !== order.net_amount_due_money.amount) throw new Error("Sandbox payment does not match the saved synthetic order.");
        payment = { id: "synthetic-payment-" + randomUUID(), order_id: order.id, location_id: locationId,
          status: "COMPLETED", amount_money: payload.amount_money };
        paymentKeys.set(payload.idempotency_key, payment); payments.set(payment.id, payment);
        order.tenders = [{ payment_id: payment.id }];
        order.state = "COMPLETED"; order.net_amount_due_money.amount = 0;
        for (const reward of rewards.values()) if (reward.order_id === order.id) reward.status = "REDEEMED";
      }
      if (loseNextPaymentResponse) { loseNextPaymentResponse = false; throw new Error("SYNTHETIC_LOST_PROVIDER_RESPONSE"); }
      return new Response(JSON.stringify({ payment }));
    }
    const orderMatch = url.pathname.match(/^\/v2\/orders\/([A-Za-z0-9_-]+)$/);
    if (orderMatch && init.method === "GET") return new Response(JSON.stringify({ order: orders.get(orderMatch[1]) }));
    const paymentMatch = url.pathname.match(/^\/v2\/payments\/([A-Za-z0-9_-]+)$/);
    if (paymentMatch && init.method === "GET") return new Response(JSON.stringify({ payment: payments.get(paymentMatch[1]) }));
    throw new Error(`Unexpected mocked sandbox endpoint ${url.pathname}.`);
  });
  beforeAll(async () => {
    if (!/^tenvo_cbt_test_[a-f0-9]{32}$/.test(new URL(process.env.DATABASE_URL!).pathname.slice(1)))
      throw new Error("A disposable rewards-test database is required.");
    vi.stubEnv("TENVO_REWARDS_TEST_ENABLED", "true");
    vi.stubEnv("TENVO_REWARDS_TEST_SQUARE_SANDBOX_ACCESS_TOKEN", "unit-only-synthetic-sandbox-token");
    vi.stubEnv("TENVO_REWARDS_TEST_SQUARE_SANDBOX_MERCHANT_ID", merchantId);
    vi.stubEnv("TENVO_REWARDS_TEST_SQUARE_SANDBOX_LOCATION_ID", locationId);
    vi.stubEnv("TENVO_SQUARE_DASHBOARD_URL", "https://rewards-webhook.example/admin/");
    vi.stubEnv("TENVO_SQUARE_SANDBOX_WEBHOOK_NOTIFICATION_URL", webhookUrl);
    vi.stubEnv("TENVO_SQUARE_SANDBOX_WEBHOOK_SIGNATURE_KEY", webhookKey);
    vi.stubGlobal("fetch", fetchMock);
    fixture = await seedSynthetic();
    routeRegressionTenantId = (await pool.query(
      "INSERT INTO tenants(slug,name,operating_mode) VALUES($1,$2,'club') RETURNING id",
      ["hammer-burger", "Synthetic Hammer Burger routing regression fixture"],
    )).rows[0].id;
    const passwordHash = (await pool.query("SELECT password_hash FROM staff_users WHERE id=$1", [fixture.owner.id])).rows[0].password_hash;
    await pool.query("INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES(NULL,$1,'Synthetic platform administrator','platform_admin',$2)",
      [`rewards-admin-${randomUUID()}@example.test`, passwordHash]);
    const emails = (await pool.query("SELECT email FROM staff_users WHERE role='platform_admin' AND tenant_id IS NULL")).rows;
    platform = request.agent(app); owner = request.agent(app);
    const platformEmail = emails.find(r => String(r.email).startsWith("rewards-admin-"))!.email;
    await platform.post("/api/staff/login").send({ email: platformEmail, password: "Synthetic-Cold-Beer-Only-2026" }).expect(200);
    await owner.post("/api/staff/login").send({ email: "cbt-owner@example.test", password: "Synthetic-Cold-Beer-Only-2026" }).expect(200);
  });
  beforeEach(async () => {
    merchantId = "synthetic-sandbox-merchant"; locationId = "synthetic-sandbox-location";
    programId = "synthetic-sandbox-program"; accountId = "synthetic-loyalty-account"; customerId = "synthetic-customer";
    vi.stubEnv("TENVO_REWARDS_TEST_SQUARE_SANDBOX_MERCHANT_ID", merchantId);
    vi.stubEnv("TENVO_REWARDS_TEST_SQUARE_SANDBOX_LOCATION_ID", locationId);
    await pool.query("TRUNCATE rewards_test_workspaces,rewards_test_throttle CASCADE");
    deviceToken = ""; devices = []; currentBalance = 0; lifetimePoints = 0;
    orders = new Map(); payments = new Map(); rewards = new Map(); paymentKeys = new Map(); rewardKeys = new Map();
    earnedKeys = new Set(); pointsEvents = []; loseNextPaymentResponse = false; rejectNextOrder = false;
    rejectNextAccount = false; existingSyntheticAccountCount = 0; syntheticSearchCursor = false; syntheticSearchUnreadable = false;
    accountCreationKeys.length = 0; paymentCreateCount = 0;
    fetchMock.mockClear();
  });
  afterAll(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); await pool.end(); });

  async function provision() {
    const r = await platform.post(adminRoute + "/provision").set("Origin", sandboxOrigin()).send({}).expect(200);
    expect(r.body.ready).toBe(true);
    expect(r.body.points).toEqual({ available: 0, lifetime: 0, customerLabel: "Synthetic rewards tester" });
    return r.body;
  }
  it("retires without deleting history, rejects stale sessions, and provisions a new merchant without transferring IDs", async () => {
    const protectedTables = ["tenants", "members", "memberships", "entitlements", "tenant_square_connections"];
    const fingerprints = async () => Promise.all(protectedTables.map(async table =>
      (await pool.query(`SELECT md5(COALESCE(string_agg(row_to_json(t)::text,',' ORDER BY row_to_json(t)::text),'')) AS hash FROM ${table} t`)).rows[0].hash));
    const before = await fingerprints();
    const snap = await provision();
    const paired = await pair();
    const unused = await platform.post(adminRoute + "/pairings").set("Origin", sandboxOrigin())
      .send({ name: "Unused synthetic device", lifetimeMinutes: 60 }).expect(201);
    const operation = await request(app).post(route + "/operations").set("Authorization", "Bearer " + paired.deviceToken)
      .send({ requestId: randomUUID(), kind: "purchase", amountCents: 1000, confirmed: true }).expect(200);
    await signedEvent("before-retirement").expect(200);
    const old = (await pool.query("SELECT * FROM rewards_test_workspaces WHERE id=$1", [snap.workspace.id])).rows[0];
    fetchMock.mockClear();
    await platform.post(`${adminRoute}/workspaces/${old.id}/retire`).set("Origin", sandboxOrigin())
      .send({ confirmed: true }).expect(200);
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(withWorkspaceLock(old.id, async () => true)).rejects.toMatchObject({ code: "TEST_WORKSPACE_RETIRED" });
    const lateEvent = await signedEvent("after-retirement").expect(200);
    expect(lateEvent.body.matched).toBe(false);
    await request(app).get(route + "/status").set("Authorization", "Bearer " + paired.deviceToken).expect(401);
    expect((await pool.query("SELECT revoked_at FROM rewards_test_devices WHERE id=$1", [paired.deviceId])).rows[0].revoked_at).not.toBeNull();
    expect((await pool.query("SELECT count(*)::int AS n FROM rewards_test_webhook_events WHERE workspace_id=$1", [old.id])).rows[0].n).toBe(1);
    const history = await platform.get(`${adminRoute}/workspaces/${old.id}/history`).expect(200);
    expect(history.body.operations[0].id).toBe(operation.body.operation.id);
    await platform.post(adminRoute + "/provision").set("Origin", sandboxOrigin()).send({}).expect(409);
    merchantId = "new-synthetic-merchant"; locationId = "new-synthetic-location"; programId = "new-synthetic-program";
    accountId = "new-synthetic-account"; customerId = "new-synthetic-customer";
    currentBalance = 0; lifetimePoints = 0; pointsEvents = [];
    vi.stubEnv("TENVO_REWARDS_TEST_SQUARE_SANDBOX_MERCHANT_ID", merchantId);
    vi.stubEnv("TENVO_REWARDS_TEST_SQUARE_SANDBOX_LOCATION_ID", locationId);
    const fresh = await provision();
    expect(fresh.workspace.id).not.toBe(old.id);
    const replacement = (await pool.query("SELECT * FROM rewards_test_workspaces WHERE id=$1", [fresh.workspace.id])).rows[0];
    expect(replacement.provision_key).not.toBe(old.provision_key);
    expect(replacement.account_id).toBe(accountId); expect(replacement.customer_id).toBe(customerId);
    expect(fresh.operations).toEqual([]);
    await request(app).post(route + "/pair").send({ code: unused.body.code, deviceName: "Old synthetic device" }).expect(401);
    await request(app).get(route + "/status").set("Authorization", "Bearer " + paired.deviceToken).expect(401);
    await platform.post(adminRoute + "/operations").set("Origin", sandboxOrigin()).send({
      workspaceId: old.id, requestId: randomUUID(), kind: "purchase", amountCents: 1000, confirmed: true,
    }).expect(409);
    await platform.post(adminRoute + "/operations").set("Origin", sandboxOrigin()).send({
      requestId: randomUUID(), kind: "purchase", amountCents: 1000, confirmed: true,
    }).expect(409);
    expect(await fingerprints()).toEqual(before);
  });

  it("blocks retirement on uncertainty and reconciles only provider-confirmed existing operations without mutations", async () => {
    const snap = await provision();
    const paired = await pair();
    await withWorkspaceLock(snap.workspace.id, async () => {
      await platform.post(`${adminRoute}/workspaces/${snap.workspace.id}/retire`).set("Origin", sandboxOrigin())
        .send({ confirmed: true }).expect(409);
    });
    const completed = await request(app).post(route + "/operations").set("Authorization", "Bearer " + paired.deviceToken)
      .send({ requestId: randomUUID(), kind: "purchase", amountCents: 1000, confirmed: true }).expect(200);
    await pool.query("UPDATE rewards_test_operations SET state='needs_review' WHERE id=$1", [completed.body.operation.id]);
    await platform.post(`${adminRoute}/workspaces/${snap.workspace.id}/retire`).set("Origin", sandboxOrigin())
      .send({ confirmed: true }).expect(409);
    fetchMock.mockClear();
    await platform.post(`${adminRoute}/workspaces/${snap.workspace.id}/reconcile`).set("Origin", sandboxOrigin())
      .send({ confirmed: true }).expect(200);
    expect(fetchMock.mock.calls.every(call => !call[1]?.method || call[1].method === "GET")).toBe(true);
    expect((await pool.query("SELECT state FROM rewards_test_operations WHERE id=$1", [completed.body.operation.id])).rows[0].state).toBe("confirmed");
    await pool.query(`INSERT INTO rewards_test_operations(workspace_id,request_key,fingerprint,kind,amount_cents)
      VALUES($1,$2,'uncertain','purchase',1000)`, [snap.workspace.id, randomUUID()]);
    await platform.post(`${adminRoute}/workspaces/${snap.workspace.id}/reconcile`).set("Origin", sandboxOrigin())
      .send({ confirmed: true }).expect(200);
    await platform.post(`${adminRoute}/workspaces/${snap.workspace.id}/retire`).set("Origin", sandboxOrigin())
      .send({ confirmed: true }).expect(409);
    await owner.get(adminRoute + "/migration").expect(403);
    await request(app).post(`${adminRoute}/workspaces/${snap.workspace.id}/retire`)
      .set("Authorization", "Bearer " + paired.deviceToken).send({ confirmed: true }).expect(403);
    await platform.post(`${adminRoute}/workspaces/${snap.workspace.id}/retire`).set("Origin", "https://wrong.example")
      .send({ confirmed: true }).expect(403);
  });
  async function pair() {
    const pairing = await platform.post(adminRoute + "/pairings").set("Origin", sandboxOrigin())
      .send({ name: "Synthetic test phone", lifetimeMinutes: 60 }).expect(201);
    const response = await request(app).post(route + "/pair").send({ code: pairing.body.code, deviceName: "Synthetic test phone" }).expect(201);
    deviceToken = response.body.deviceToken;
    devices.push({ deviceId: response.body.deviceId,
      codeHash: createHash("sha256").update(deviceToken).digest("hex") });
    return response.body;
  }
  async function createDevice() {
    await provision();
    return pair();
  }

  function signedEvent(id: string, account = accountId, signature?: string) {
    const raw = JSON.stringify({
      merchant_id: merchantId, event_id: id, type: "loyalty.event.created",
      created_at: "2026-11-19T12:00:00Z",
      data: { object: { loyalty_event: { loyalty_account_id: account, accumulate_points: { points: 999999 } } } },
    });
    return request(app).post("/api/webhooks/square/sandbox")
      .set("Content-Type", "application/json")
      .set("square-environment", "Sandbox")
      .set("x-square-hmacsha256-signature", signature ??
        createHmac("sha256", webhookKey).update(webhookUrl).update(raw).digest("base64"))
      .send(raw);
  }

  async function firstStreamEvent(token: string, after: string): Promise<string> {
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address() as { port: number };
    try {
      return await new Promise<string>((resolve, reject) => {
        const call = httpGet({
          hostname: "127.0.0.1", port: address.port,
          path: `${route}/events?after=${after}`.replace(/^\/rewards-test/, "/api/rewards-test"),
          headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
        }, response => {
          if (response.statusCode !== 200) { response.resume(); reject(new Error(`Stream status ${response.statusCode}`)); return; }
          let received = "";
          response.setEncoding("utf8");
          response.on("data", chunk => {
            received += chunk;
            if (received.includes("event: rewards-test.loyalty.changed") && received.endsWith("\n\n")) {
              resolve(received); call.destroy();
            }
          });
        });
        call.setTimeout(4000, () => { call.destroy(); reject(new Error("No replayed event")); });
        call.on("error", reject);
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }

  it("authenticates event channels and rejects tenant, workspace, and account overrides", async () => {
    await createDevice();
    await request(app).get(route + "/events?after=0").expect(401);
    await owner.get(adminRoute + "/events?after=0").expect(403);
    await request(app).get(adminRoute + "/events?after=0").set("Authorization", `Bearer ${deviceToken}`).expect(403);
    for (const suffix of ["&workspaceId=other", "&accountId=other", "&tenantId=other", "&after=1"]) {
      await request(app).get(route + "/events?after=0" + suffix).set("Authorization", `Bearer ${deviceToken}`).expect(400);
    }
    await request(app).get(route + "/events?after=0").set("Authorization", `Bearer ${deviceToken}`)
      .set("X-Tenant-Id", "hammer-burger").expect(400);
    await request(app).get(route + "/events?after=-1").set("Authorization", `Bearer ${deviceToken}`).expect(400);
    await request(app).post(route + "/device/disconnect").set("Authorization", `Bearer ${deviceToken}`).send({}).expect(200);
    await request(app).get(route + "/events?after=0").set("Authorization", `Bearer ${deviceToken}`).expect(401);
  });

  it("persists signed synthetic updates once and replays to two paired devices without tenant events", async () => {
    await createDevice();
    const firstToken = deviceToken;
    await pair();
    await signedEvent("forged", accountId, "forged").expect(401);
    await signedEvent("wrong-environment").set("square-environment", "Production").expect(401);
    await signedEvent("other-account", "another-customer-account").expect(200);
    expect((await pool.query("SELECT count(*)::int AS n FROM rewards_test_webhook_events")).rows[0].n).toBe(0);
    const tenantCount = (await pool.query("SELECT count(*)::int AS n FROM square_webhook_events")).rows[0].n;

    currentBalance = 38; lifetimePoints = 107;
    await signedEvent("earn").expect(200).expect(({ body }) => expect(body).toMatchObject({ rewardsTest: true, duplicate: false }));
    await signedEvent("earn").expect(200).expect(({ body }) => expect(body.duplicate).toBe(true));
    const snapshot = await request(app).get(route + "/status").set("Authorization", `Bearer ${firstToken}`).expect(200);
    expect(snapshot.body.points).toMatchObject({ available: 38, lifetime: 107 });
    expect(snapshot.body.eventCursor).not.toBe("0");
    const firstReplay = await firstStreamEvent(firstToken, "0");
    const secondReplay = await firstStreamEvent(deviceToken, "0");
    expect(firstReplay).toContain(`id: ${snapshot.body.eventCursor}`);
    expect(secondReplay).toContain(`id: ${snapshot.body.eventCursor}`);
    expect(firstReplay).not.toMatch(/999999|balance|phone|sandbox-token/);

    currentBalance = 37;
    await signedEvent("redeem").expect(200);
    const resumed = await firstStreamEvent(firstToken, snapshot.body.eventCursor);
    expect(resumed).not.toContain(`id: ${snapshot.body.eventCursor}\n`);
    const updated = await platform.get(adminRoute).expect(200);
    expect(updated.body.points).toMatchObject({ available: 37, lifetime: 107 });
    expect((await pool.query("SELECT count(*)::int AS n FROM rewards_test_webhook_events")).rows[0].n).toBe(2);
    expect((await pool.query("SELECT count(*)::int AS n FROM square_webhook_events")).rows[0].n).toBe(tenantCount);
  });

  it("keeps the rewards-test tenant guard scoped across the combined application routes", async () => {
    const tenantHeader = { "X-Tenant-Id": "hammer-burger" };

    const tenantConfig = await request(app).get("/api/tenant/hammer-burger").set(tenantHeader).expect(200);
    expect(tenantConfig.body.name).toBe("Synthetic Hammer Burger routing regression fixture");
    expect(tenantConfig.headers["cache-control"]).toContain("public");

    const memberCatalog = await request(app).get("/api/member/points/catalog").set(tenantHeader).expect(401);
    expect(memberCatalog.body.error).toBe("MEMBER_AUTH_REQUIRED");
    expect(memberCatalog.headers["cache-control"]).not.toBe("no-store, private");
    await request(app).get("/api/club/plans").set(tenantHeader).expect(401);
    await request(app).get("/api/staff/me").set(tenantHeader).expect(401);

    const signedIn = await owner.get("/api/staff/me").set(tenantHeader).expect(200);
    expect(signedIn.body.tenantId).toBe(fixture.tenant);
    const overview = await owner.get("/api/admin/overview").set(tenantHeader).expect(200);
    expect(overview.body.tenant.name).toBe("Cold Beer Tracker · Synthetic sandbox");
    const platformTenants = await platform.get("/api/platform/tenants").set(tenantHeader).expect(200);
    expect(platformTenants.headers["cache-control"]).not.toBe("no-store, private");
    expect(platformTenants.body.tenants.some((tenant: any) => tenant.id === routeRegressionTenantId)).toBe(true);

    const squareStatus = await owner.get("/api/admin/integrations/square/production").set(tenantHeader).expect(200);
    expect(squareStatus.body.environment).toBe("production");

    await request(app).get(route + "/status").expect(401).expect(({ body }) => {
      expect(body.error).toBe("TEST_DEVICE_AUTH_REQUIRED");
    });
    const tenantOverride = await request(app).get(route + "/status").set(tenantHeader).expect(400);
    expect(tenantOverride.body).toMatchObject({ error: "CLIENT_TENANT_REJECTED" });
  });

  it("logs sanitized Square account rejections and retries with the same synthetic idempotency key", async () => {
    rejectNextAccount = true;
    const failedProvision = await platform.post(adminRoute + "/provision")
      .set("Origin", sandboxOrigin()).send({}).expect(502);
    expect(failedProvision.body).toMatchObject({ error: "SQUARE_REQUEST_REJECTED" });
    expect(JSON.stringify(failedProvision.body)).not.toContain("BAD_REQUEST");
    expect(JSON.stringify(failedProvision.body)).not.toContain("SYNTHETIC_SECRET_SENTINEL");

    const workspace = (await pool.query(
      "SELECT provision_key,account_id FROM rewards_test_workspaces WHERE key=$1",
      ["tenvo-synthetic-square-rewards"],
    )).rows[0];
    expect(workspace.account_id).toBeNull();
    const expectedKey = `rt_${String(workspace.provision_key).replaceAll("-", "")}_account`;

    const recovered = await platform.post(adminRoute + "/provision")
      .set("Origin", sandboxOrigin()).send({}).expect(200);
    expect(recovered.body.ready).toBe(true);
    expect(accountCreationKeys).toEqual([expectedKey, expectedKey]);
  });

  it("adopts only the matching synthetic Sandbox account and remains repeat-safe", async () => {
    existingSyntheticAccountCount = 1;
    const first = await platform.post(adminRoute + "/provision")
      .set("Origin", sandboxOrigin()).send({}).expect(200);
    const second = await platform.post(adminRoute + "/provision")
      .set("Origin", sandboxOrigin()).send({}).expect(200);

    expect(first.body.ready).toBe(true);
    expect(second.body.ready).toBe(true);
    expect(accountCreationKeys).toHaveLength(0);
    const saved = (await pool.query(
      "SELECT account_id,customer_id FROM rewards_test_workspaces WHERE key=$1",
      ["tenvo-synthetic-square-rewards"],
    )).rows[0];
    expect(saved).toEqual({ account_id: accountId, customer_id: customerId });
  });

  it("refuses ambiguous matching synthetic accounts without creating another", async () => {
    existingSyntheticAccountCount = 2;
    const response = await platform.post(adminRoute + "/provision")
      .set("Origin", sandboxOrigin()).send({}).expect(409);
    expect(response.body.error).toBe("SYNTHETIC_ACCOUNT_AMBIGUOUS");
    expect(accountCreationKeys).toHaveLength(0);
  });

  it("creates the synthetic account when Square returns an empty search object", async () => {
    existingSyntheticAccountCount = 0;
    const response = await platform.post(adminRoute + "/provision")
      .set("Origin", sandboxOrigin()).send({}).expect(200);
    expect(response.body.ready).toBe(true);
    expect(accountCreationKeys).toHaveLength(1);
  });

  it("does not treat an unreadable search response as an empty result", async () => {
    syntheticSearchUnreadable = true;
    const response = await platform.post(adminRoute + "/provision")
      .set("Origin", sandboxOrigin()).send({}).expect(502);
    expect(response.body.error).toBe("SQUARE_UNCERTAIN");
    expect(accountCreationKeys).toHaveLength(0);
  });

  it("fails closed when the synthetic account search is incomplete", async () => {
    syntheticSearchCursor = true;
    const response = await platform.post(adminRoute + "/provision")
      .set("Origin", sandboxOrigin()).send({}).expect(503);
    expect(response.body.error).toBe("SYNTHETIC_ACCOUNT_SEARCH_INCOMPLETE");
    expect(accountCreationKeys).toHaveLength(0);
  });

  it("limits administrator controls to platform admins and never inherits a restaurant tenant", async () => {
    await owner.get(adminRoute).expect(403);
    await request(app).get(adminRoute).expect(401);
    const setup = await platform.get(adminRoute).expect(200);
    expect(setup.body).toMatchObject({ enabled: true, configured: true, ready: false, storageReady: true,
      workspace: null, points: null, tiers: [], activity: [], operations: [], setupNeeded: ["synthetic_workspace_not_provisioned"] });
    expect(fetchMock).not.toHaveBeenCalled();
    await provision();
    expect(fetchMock.mock.calls.every(call => new URL(String(call[0])).origin === "https://connect.squareupsandbox.com")).toBe(true);
    await platform.get(adminRoute + "?tenantId=" + fixture.tenant).expect(400);
    await platform.post(adminRoute + "/provision").set("Origin", "https://attacker.example").send({}).expect(403);
    await owner.get(adminRoute).set("Authorization", "Bearer rtest_synthetic-token").expect(403);
  });

  it("consumes a pairing code once, stores only a token hash, and can revoke a device", async () => {
    await provision();
    const before = (await pool.query("SELECT count(*) AS n FROM members")).rows[0].n;
    const pairing = await platform.post(adminRoute + "/pairings").set("Origin", sandboxOrigin())
      .send({ name: "Synthetic tablet", lifetimeMinutes: 60 }).expect(201);
    expect(pairing.body.code).toMatch(/^\d{3} \d{3}$/);
    const rawPairingCode = pairing.body.code.replace(" ", "");
    const ttl = Date.parse(pairing.body.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(9 * 60 * 1000);
    expect(ttl).toBeLessThanOrEqual(10 * 60 * 1000);
    const pairingRow = (await pool.query("SELECT code_hash FROM rewards_test_pairings WHERE id=$1", [pairing.body.id])).rows[0];
    expect(pairingRow.code_hash).toBe(pairingDigest(rawPairingCode));
    expect(pairingRow.code_hash).not.toBe(createHash("sha256").update(rawPairingCode).digest("hex"));
    const [first, replay] = await Promise.all([
      request(app).post(route + "/pair").send({ code: pairing.body.code, deviceName: "Synthetic tablet" }),
      request(app).post(route + "/pair").send({ code: pairing.body.code, deviceName: "Synthetic tablet" }),
    ]);
    expect([first.status, replay.status].sort()).toEqual([201, 401]);
    const paired = first.status === 201 ? first.body : replay.body;
    deviceToken = paired.deviceToken;
    const saved = (await pool.query("SELECT token_hash, name FROM rewards_test_devices WHERE id=$1", [paired.deviceId])).rows[0];
    expect(saved.token_hash).toBe(createHash("sha256").update(deviceToken).digest("hex"));
    expect(saved.token_hash).not.toContain(deviceToken);
    expect(saved.name).toBe("Synthetic tablet");
    expect(paired).toMatchObject({ scope: "synthetic_rewards_test_only", environment: "sandbox", workspaceId: expect.any(String) });
    expect(await platform.post(adminRoute + "/devices/" + paired.deviceId + "/revoke").set("Origin", sandboxOrigin()).send({}).expect(200).then(r => r.body)).toEqual({ revoked: true });
    await request(app).get(route + "/status").set("Authorization", "Bearer " + deviceToken).expect(401);
    await request(app).get("/api/staff/me").set("Authorization", "Bearer " + deviceToken).expect(401);
    expect((await pool.query("SELECT count(*) AS n FROM members")).rows[0].n).toEqual(before);
  });

  it("accepts leading zeros with or without a space and preserves unexpired legacy codes", async () => {
    await provision();
    const ws = (await pool.query("SELECT id FROM rewards_test_workspaces WHERE key=$1", [WORKSPACE_KEY])).rows[0];
    const seedCode = async (code: string, codeHash: string) => {
      await pool.query(`INSERT INTO rewards_test_pairings(workspace_id,code_hash,name,created_by,device_minutes,expires_at)
        VALUES($1,$2,'Synthetic compatibility test',$3,60,now()+interval '10 minutes')`,
        [ws.id, codeHash, fixture.owner.id]);
      return request(app).post(route + "/pair").send({ code, deviceName: "Synthetic compatibility device" }).expect(201);
    };

    const spaced = await seedCode("000 042", pairingDigest("000042"));
    const unspaced = await seedCode("000043", pairingDigest("000043"));
    const legacyCode = "0123456789ABCDEF01234567";
    const legacy = await seedCode(legacyCode, digest(legacyCode));
    expect(spaced.body.deviceToken).toMatch(/^rtest_[A-Za-z0-9_-]{43}$/);
    expect(unspaced.body.deviceToken).toMatch(/^rtest_[A-Za-z0-9_-]{43}$/);
    expect(legacy.body.deviceToken).toMatch(/^rtest_[A-Za-z0-9_-]{43}$/);
  });

  it("rejects an expired six-digit code", async () => {
    await provision();
    const pairing = await platform.post(adminRoute + "/pairings").set("Origin", sandboxOrigin())
      .send({ name: "Synthetic expiring device", lifetimeMinutes: 60 }).expect(201);
    await pool.query("UPDATE rewards_test_pairings SET expires_at=now()-interval '1 second' WHERE id=$1", [pairing.body.id]);
    const response = await request(app).post(route + "/pair").send({
      code: pairing.body.code.replace(" ", ""), deviceName: "Synthetic expired device",
    }).expect(401);
    expect(response.body.error).toBe("PAIRING_INVALID");
  });

  it("retries generated code collisions and keeps active codes unique", async () => {
    await provision();
    const candidates = ["000123", "000123", "000124"];
    let generated = 0;
    const nextCandidate = () => candidates[generated++] ?? "000125";
    const first = await createPairing("Synthetic collision one", 60, fixture.owner.id, nextCandidate);
    const second = await createPairing("Synthetic collision two", 60, fixture.owner.id, nextCandidate);
    expect(first.code).toBe("000 123");
    expect(second.code).toBe("000 124");
    expect(generated).toBe(3);
    const active = await pool.query(`SELECT count(*)::int AS total,count(DISTINCT code_hash)::int AS unique_codes
      FROM rewards_test_pairings WHERE consumed_at IS NULL AND expires_at>now()`);
    expect(active.rows[0]).toEqual({ total: 2, unique_codes: 2 });
  });

  it("limits failed short-code guesses per IP and across the workspace", async () => {
    await provision();
    const attempt = (ip: string) => request(app).post(route + "/pair")
      .set("X-Forwarded-For", ip).send({ code: "000000", deviceName: "Synthetic guess" });

    for (let i = 0; i < 5; i++) await attempt("198.51.100.1").expect(401);
    await attempt("198.51.100.1").expect(429);
    for (let i = 0; i < 25; i++) await attempt(`198.51.100.${10 + i}`).expect(401);
    const globallyLimited = await attempt("198.51.100.50").expect(429);
    expect(globallyLimited.body.error).toBe("TEST_RATE_LIMITED");
  });

  it("confirms Square balances, executes a sandbox purchase and reward redemption, and shares the order", async () => {
    const paired = await createDevice();
    const unchanged = {
      tenants: (await pool.query("SELECT count(*) AS n FROM tenants")).rows[0].n,
      members: (await pool.query("SELECT count(*) AS n FROM members")).rows[0].n,
      memberships: (await pool.query("SELECT count(*) AS n FROM memberships")).rows[0].n,
    };
    const snapshot = await request(app).get(route + "/status").set("Authorization", "Bearer " + paired.deviceToken).expect(200);
    expect(snapshot.headers["cache-control"]).toContain("no-store");
    expect(snapshot.body).toMatchObject({ ready: true, points: { available: 0, lifetime: 0 }, tiers: [{ id: tierId, points: 10 }] });
    const purchaseId = randomUUID();
    const purchase = await request(app).post(route + "/operations").set("Authorization", "Bearer " + paired.deviceToken)
      .send({ requestId: purchaseId, kind: "purchase", amountCents: 1000, confirmed: true }).expect(200);
    expect(purchase.body.operation).toMatchObject({ requestId: purchaseId, kind: "purchase", state: "confirmed",
      synthetic: true, amountCents: 1000, currency: "USD", rewardTierId: null, paymentId: expect.any(String), orderId: expect.any(String) });
    const order = purchase.body.operation.orderId;
    expect(orders.get(order).customer_id).toBe(customerId);
    expect(fetchMock.mock.calls.filter(c => new URL(String(c[0])).pathname === "/v2/payments")
      .every(c => JSON.parse(String(c[1]?.body)).source_id === "cnon:card-nonce-ok")).toBe(true);
    const repeated = await request(app).post(route + "/operations").set("Authorization", "Bearer " + paired.deviceToken)
      .send({ requestId: purchaseId, kind: "purchase", amountCents: 1000, confirmed: true }).expect(200);
    expect(repeated.body.operation.id).toBe(purchase.body.operation.id);
    await request(app).post(route + "/operations").set("Authorization", "Bearer " + paired.deviceToken)
      .send({ requestId: purchaseId, kind: "purchase", amountCents: 1200, confirmed: true }).expect(409);

    const redemptionId = randomUUID();
    const redemption = await request(app).post(route + "/operations").set("Authorization", "Bearer " + paired.deviceToken)
      .send({ requestId: redemptionId, kind: "redeem", amountCents: 1000, rewardTierId: tierId, confirmed: true }).expect(200);
    expect(redemption.body.operation).toMatchObject({ requestId: redemptionId, kind: "redeem", state: "confirmed", orderId: expect.any(String), rewardId: expect.any(String) });
    expect(orders.get(redemption.body.operation.orderId).total_money.amount).toBe(900);
    const shared = await request(app).get(route + "/operations/" + purchase.body.operation.id)
      .set("Authorization", "Bearer " + paired.deviceToken).expect(200);
    expect(shared.body.operation.orderId).toBe(order);
    const dashboard = await platform.get(adminRoute).expect(200);
    expect(dashboard.body.operations.map((o: any) => o.id)).toContain(redemption.body.operation.id);
    expect(dashboard.body.points).toEqual({ available: 9, lifetime: 19, customerLabel: "Synthetic rewards tester" });
    expect(dashboard.body.activity.some((e: any) => e.type === "ACCUMULATE_POINTS")).toBe(true);
    expect((await pool.query("SELECT count(*) AS n FROM tenants")).rows[0].n).toEqual(unchanged.tenants);
    expect((await pool.query("SELECT count(*) AS n FROM members")).rows[0].n).toEqual(unchanged.members);
    expect((await pool.query("SELECT count(*) AS n FROM memberships")).rows[0].n).toEqual(unchanged.memberships);
  });

  it("returns 202 when Square's payment response is lost and reconciles the already-paid order", async () => {
    const paired = await createDevice();
    const requestId = randomUUID();
    loseNextPaymentResponse = true;
    const intent = { requestId, kind: "purchase", amountCents: 2500, confirmed: true };
    const pending = await request(app).post(route + "/operations").set("Authorization", "Bearer " + paired.deviceToken)
      .send(intent).expect(202);
    expect(pending.body.operation).toMatchObject({ requestId, state: "pending", synthetic: true });
    expect(pending.body.operation.paymentId).toBeNull();
    const leaseToken = randomUUID();
    await pool.query(`UPDATE rewards_test_operations SET lease_token=$1,lease_expires_at=now()+interval '3 minutes'
      WHERE id=$2`, [leaseToken, pending.body.operation.id]);
    const beforeBusyRetry = fetchMock.mock.calls.length;
    const busy = await request(app).post(route + "/operations/" + pending.body.operation.id + "/retry")
      .set("Authorization", "Bearer " + paired.deviceToken).send({}).expect(202);
    expect(busy.body.operation).toMatchObject({ id: pending.body.operation.id, state: "pending" });
    expect(fetchMock.mock.calls).toHaveLength(beforeBusyRetry);
    await pool.query("UPDATE rewards_test_operations SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [pending.body.operation.id]);
    const retry = await request(app).post(route + "/operations/" + pending.body.operation.id + "/retry")
      .set("Authorization", "Bearer " + paired.deviceToken).send({});
    expect(`${retry.body.operation.state}:${retry.body.operation.errorCode}`).toBe("confirmed:null");
    expect(retry.body.operation).toMatchObject({ id: pending.body.operation.id, requestId, state: "confirmed" });
    expect(paymentCreateCount).toBe(1); // Reconcile Square's confirmed order tender; never issue a second charge.
    expect(paymentKeys.size).toBe(1);
    const paymentRequests = fetchMock.mock.calls.filter(c => new URL(String(c[0])).pathname === "/v2/payments");
    expect(paymentRequests).toHaveLength(1);
    expect(JSON.parse(String(paymentRequests[0][1]?.body)).idempotency_key)
      .toBe(`rt_${pending.body.operation.id.replaceAll("-", "")}_payment`);
    const persisted = (await pool.query("SELECT lease_token,lease_expires_at FROM rewards_test_operations WHERE id=$1", [pending.body.operation.id])).rows[0];
    expect(persisted).toMatchObject({ lease_token: null, lease_expires_at: null });
  });

  it("marks a definitive Square validation rejection failed and permits a fresh safe test", async () => {
    const paired = await createDevice();
    rejectNextOrder = true;
    const rejected = await request(app).post(route + "/operations").set("Authorization", "Bearer " + paired.deviceToken)
      .send({ requestId: randomUUID(), kind: "purchase", amountCents: 1000, confirmed: true }).expect(409);
    expect(rejected.body.operation).toMatchObject({ state: "failed", errorCode: "SQUARE_REQUEST_REJECTED", orderId: null, paymentId: null });
    const success = await request(app).post(route + "/operations").set("Authorization", "Bearer " + paired.deviceToken)
      .send({ requestId: randomUUID(), kind: "purchase", amountCents: 1000, confirmed: true }).expect(200);
    expect(success.body.operation).toMatchObject({ state: "confirmed", synthetic: true });
  });

  it("rejects real-customer fields, client-selected tenants, and source IDs", async () => {
    const paired = await createDevice();
    const auth = { Authorization: "Bearer " + paired.deviceToken };
    await request(app).get(route + "/status?tenantId=" + fixture.tenant).set(auth).expect(400);
    await request(app).post(route + "/operations").set(auth).send({
      requestId: randomUUID(), kind: "purchase", amountCents: 1000, confirmed: true, customerPhone: "+14155550199",
    }).expect(400);
    await request(app).post(route + "/operations").set(auth).send({
      requestId: randomUUID(), kind: "purchase", amountCents: 1000, confirmed: true, sourceId: "real-card",
    }).expect(400);
    const disconnected = await request(app).post(route + "/device/disconnect").set(auth).send({}).expect(200);
    expect(disconnected.body).toEqual({ disconnected: true });
    await request(app).get(route + "/status").set(auth).expect(401);
  });
});
