// Purchases from any point of sale earn points once, refunds take them back, and Clover connects and
// sends orders. Clover itself is replaced by a fake; nothing leaves the sandbox.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import { pool } from "@workspace/db";
import app from "../src/app";
import { baseUrls } from "../src/config/base-urls";
import { recordPosPurchase, voidPosPurchase } from "../src/server/pos/purchases";
import { setCloverFetchForTests } from "../src/server/pos/clover";

describe.runIf(process.env.CLUB_TEST_DATABASE === "true")("POS purchases and Clover", () => {
  const suffix = randomUUID().slice(0, 8), password = "Synthetic-Pos-2026";
  const origin = new URL(baseUrls.admin).origin;
  const MERCHANT = "SYNTHM" + suffix.toUpperCase().replace(/[^A-Z0-9]/g, "0");
  const AUTH = "synthetic-clover-auth-" + suffix;
  let tenant: string, noPoints: string, other: string, member: string;
  let admin: ReturnType<typeof request.agent>, owner: ReturnType<typeof request.agent>, otherOwner: ReturnType<typeof request.agent>;
  const saved = { ...process.env };
  const balance = async (t: string, m: string) => {
    const state = (await pool.query("SELECT state FROM shift4_ledgers WHERE tenant_id=$1", [t])).rows[0]?.state;
    const row = (state?.balances ?? []).find((b: [string, number]) => b[0] === JSON.stringify([t, m]));
    return row ? row[1] / 100 : 0;
  };

  beforeAll(async () => {
    const hash = await bcrypt.hash(password, 10);
    tenant = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic POS brewery') RETURNING id", ["pos-" + suffix])).rows[0].id;
    noPoints = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic no points') RETURNING id", ["pos-np-" + suffix])).rows[0].id;
    other = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic other POS') RETURNING id", ["pos-o-" + suffix])).rows[0].id;
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      (NULL,$1,'Synthetic POS admin','platform_admin',$2),($3,$4,'Synthetic POS owner','owner',$2),($5,$6,'Synthetic other owner','owner',$2)`,
      [`pos-admin-${suffix}@example.test`, hash, tenant, `pos-owner-${suffix}@example.test`, other, `pos-other-${suffix}@example.test`]);
    admin = request.agent(app); owner = request.agent(app); otherOwner = request.agent(app);
    for (const [agent, email] of [[admin, `pos-admin-${suffix}@example.test`], [owner, `pos-owner-${suffix}@example.test`], [otherOwner, `pos-other-${suffix}@example.test`]] as const)
      await agent.post("/api/staff/login").send({ email, password }).expect(200);
    for (const t of [tenant, other]) await admin.put(`/api/platform/tenants/${t}/modules`).send({ points: { enabled: true } }).expect(200);
    member = (await pool.query(
      "INSERT INTO members(tenant_id,name,email,phone,phone_verified_at) VALUES($1,'Synthetic Pat',$2,'+15550001234',now()) RETURNING id",
      [tenant, `pat-${suffix}@example.test`])).rows[0].id;
    await pool.query("INSERT INTO members(tenant_id,name,phone,phone_verified_at) VALUES($1,'Synthetic Pat elsewhere','+15550001234',now())", [noPoints]);
  });
  afterAll(() => { process.env = saved; setCloverFetchForTests(); });

  it("earns points once per purchase and finds the member by phone or email", async () => {
    const base = { tenantId: tenant, provider: "toast", occurredAt: new Date() };
    const first = await recordPosPurchase({ ...base, externalId: "T-1", amountCents: 1250, eligibleCents: 1140, customer: { phone: "(555) 000-1234" } });
    expect(first).toMatchObject({ status: "applied", memberId: member, points: 11.4, duplicate: false });
    const again = await recordPosPurchase({ ...base, externalId: "T-1", amountCents: 1250, eligibleCents: 1140, customer: { phone: "5550001234" } });
    expect(again).toMatchObject({ id: first.id, duplicate: true });
    const byEmail = await recordPosPurchase({ ...base, externalId: "T-2", amountCents: 500, customer: { email: `PAT-${suffix}@example.test` } });
    expect(byEmail).toMatchObject({ status: "applied", points: 5 });
    expect(await balance(tenant, member)).toBe(16.4);
    const stranger = await recordPosPurchase({ ...base, externalId: "T-3", amountCents: 900, customer: { phone: "5559999999" } });
    expect(stranger).toMatchObject({ status: "unmatched", memberId: null, points: 0 });
    const noModule = await recordPosPurchase({ ...base, tenantId: noPoints, externalId: "T-1", amountCents: 900, customer: { phone: "5550001234" } });
    expect(noModule.status).toBe("no_points");
    await expect(recordPosPurchase({ ...base, externalId: "T-4", amountCents: 100, eligibleCents: 200 })).rejects.toThrow();
    // No customer contact details are kept.
    const cols = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='pos_purchases'")).rows.map((r) => r.column_name);
    expect(cols.some((c) => /phone|email/.test(c))).toBe(false);
  });

  it("shows POS purchases in the member's history and lifetime points", async () => {
    const r = await owner.get(`/api/admin/points/members/${member}`).expect(200);
    expect(r.body.member.spendableBalance).toBe(16.4);
    expect(r.body.member.lifetimeEarned).toBe(16.4);
    expect(r.body.history.filter((h: any) => h.reason === "toast purchase")).toHaveLength(2);
  });

  it("takes points back on a refund, never below zero", async () => {
    await owner.post(`/api/admin/points/members/${member}/adjustments`).set("Origin", origin)
      .send({ delta: -10, reason: "Synthetic reward", idempotencyKey: `pos-spend-${suffix}`, confirm: true }).expect(200);
    expect(await balance(tenant, member)).toBeCloseTo(6.4);
    const voided = await voidPosPurchase(tenant, "toast", "T-1");
    expect(voided).toMatchObject({ status: "voided", duplicate: false });
    expect(await balance(tenant, member)).toBe(0);
    expect((await voidPosPurchase(tenant, "toast", "T-1"))?.duplicate).toBe(true);
    expect(await voidPosPurchase(tenant, "toast", "never-seen")).toBeNull();
  });

  it("lets Tenvo name the POS and shows owners how it connects", async () => {
    await admin.put(`/api/platform/tenants/${tenant}/settings`).send({ orderingMode: "clover" }).expect(200);
    delete process.env.CLOVER_APP_ID;
    const r = await owner.get("/api/admin/pos").expect(200);
    expect(r.body).toMatchObject({ provider: "clover", connection: "connect", clover: { configured: false, status: "disconnected" } });
    await owner.post("/api/admin/pos/clover/connect").set("Origin", origin).expect(503);
  });

  it("connects Clover with a one-time sign-in and keeps tokens encrypted", async () => {
    Object.assign(process.env, { CLOVER_APP_ID: "SYNTHAPP", CLOVER_APP_SECRET: "synthetic-secret", CLOVER_WEBHOOK_AUTH_CODE: AUTH, POS_TOKEN_KEY: "ab".repeat(32), CLOVER_ENV: "sandbox" });
    const calls: string[] = [];
    setCloverFetchForTests(async (url, init) => {
      calls.push(url);
      if (url.endsWith("/oauth/v2/token")) {
        expect(JSON.parse(String(init?.body))).toMatchObject({ client_id: "SYNTHAPP", client_secret: "synthetic-secret", code: "synthetic-code" });
        return new Response(JSON.stringify({ access_token: "synthetic-access-token", access_token_expiration: Math.floor(Date.now() / 1000) + 3600, refresh_token: "synthetic-refresh" }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });
    const start = await owner.post("/api/admin/pos/clover/connect").set("Origin", origin).expect(200);
    const url = new URL(start.body.authorizationUrl);
    expect(url.origin).toBe("https://sandbox.dev.clover.com");
    expect(url.searchParams.get("client_id")).toBe("SYNTHAPP");
    const state = url.searchParams.get("state")!;
    // Another owner cannot finish this sign-in.
    await otherOwner.get(`/api/admin/pos/clover/callback?code=synthetic-code&merchant_id=${MERCHANT}&state=${state}`).expect(303)
      .expect((r) => expect(r.headers.location).toContain("clover=expired"));
    const done = await owner.get(`/api/admin/pos/clover/callback?code=synthetic-code&merchant_id=${MERCHANT}&state=${state}`).expect(303);
    expect(done.headers.location).toContain("panel=pos&clover=connected");
    await owner.get(`/api/admin/pos/clover/callback?code=synthetic-code&merchant_id=${MERCHANT}&state=${state}`).expect(303)
      .expect((r) => expect(r.headers.location).toContain("clover=expired"));
    const row = (await pool.query("SELECT * FROM tenant_pos_connections WHERE tenant_id=$1 AND provider='clover'", [tenant])).rows[0];
    expect(row).toMatchObject({ status: "connected", merchant_id: MERCHANT });
    expect(row.token_ciphertext).not.toContain("synthetic-access-token");
    expect(row.refresh_ciphertext).not.toContain("synthetic-refresh");
    // The same Clover account can't be connected to a second business.
    const s2 = new URL((await otherOwner.post("/api/admin/pos/clover/connect").set("Origin", origin).expect(200)).body.authorizationUrl).searchParams.get("state");
    await otherOwner.get(`/api/admin/pos/clover/callback?code=synthetic-code&merchant_id=${MERCHANT}&state=${s2}`).expect(303)
      .expect((r) => expect(r.headers.location).toContain("clover=merchant_in_use"));
    expect((await owner.get("/api/admin/pos").expect(200)).body.clover).toMatchObject({ configured: true, sandbox: true, status: "connected", merchantId: MERCHANT });
  });

  it("turns signed Clover order webhooks into purchases and refunds", async () => {
    let paymentState = "PAID";
    setCloverFetchForTests(async (url, init) => {
      expect(url).toContain(`/v3/merchants/${MERCHANT}/orders/ORDERSYNTH1`);
      expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer synthetic-access-token");
      return new Response(JSON.stringify({
        id: "ORDERSYNTH1", createdTime: Date.now(), currency: "USD", paymentState,
        payments: { elements: [{ amount: 2000, taxAmount: 150, result: "SUCCESS" }, { amount: 999, taxAmount: 0, result: "FAIL" }] },
        customers: { elements: [{ phoneNumbers: { elements: [{ phoneNumber: "555-000-1234" }] } }] },
      }), { status: 200 });
    });
    const event = { appId: "SYNTHAPP", merchants: { [MERCHANT]: [{ objectId: "O:ORDERSYNTH1", type: "CREATE", ts: Date.now() }] } };
    await request(app).post("/api/webhooks/clover").send(event).expect(401);
    await request(app).post("/api/webhooks/clover").set("X-Clover-Auth", "wrong").send(event).expect(401);
    await request(app).post("/api/webhooks/clover").set("X-Clover-Auth", AUTH).send(event).expect(200);
    await request(app).post("/api/webhooks/clover").set("X-Clover-Auth", AUTH).send(event).expect(200);
    const p = (await pool.query("SELECT * FROM pos_purchases WHERE tenant_id=$1 AND provider='clover'", [tenant])).rows;
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ external_id: "ORDERSYNTH1", amount_cents: 2000, eligible_cents: 1850, status: "applied", points_units: 1850 });
    expect(await balance(tenant, member)).toBe(18.5);
    paymentState = "REFUNDED";
    await request(app).post("/api/webhooks/clover").set("X-Clover-Auth", AUTH).send({ ...event, merchants: { [MERCHANT]: [{ objectId: "O:ORDERSYNTH1", type: "UPDATE" }] } }).expect(200);
    expect(await balance(tenant, member)).toBe(0);
    // Unknown merchants are ignored; the setup call only carries a verification code.
    await request(app).post("/api/webhooks/clover").set("X-Clover-Auth", AUTH).send({ merchants: { UNKNOWNMERCHANT1: [{ objectId: "O:ORDERSYNTH1", type: "CREATE" }] } }).expect(200);
    await request(app).post("/api/webhooks/clover").send({ verificationCode: "synthetic-verify" }).expect(200);
    const summary = (await owner.get("/api/admin/pos").expect(200)).body.purchases;
    expect(summary.find((s: any) => s.provider === "clover")).toMatchObject({ purchases: 1, matched: 0 });
  });

  it("disconnects Clover and forgets its tokens", async () => {
    await owner.post("/api/admin/pos/clover/disconnect").set("Origin", origin).expect(200).expect((r) => expect(r.body.status).toBe("disconnected"));
    const row = (await pool.query("SELECT token_ciphertext, refresh_ciphertext FROM tenant_pos_connections WHERE tenant_id=$1 AND provider='clover'", [tenant])).rows[0];
    expect(row).toEqual({ token_ciphertext: null, refresh_ciphertext: null });
  });
});
