import { beforeAll, afterAll, it, expect, describe } from "vitest";
import { randomUUID } from "node:crypto";
// Run only against an explicitly supplied disposable database with the full schema applied.
const enabled = process.env.SHIFT4_TEST_DATABASE === "true";
describe.skipIf(!enabled)("PostgreSQL loyalty integration", () => {
  let pool: any, processRequest: any, app: any;
  const tenant = randomUUID(),
    other = randomUUID(),
    member = randomUUID(),
    foreign = randomUUID();
  const store = "test-" + randomUUID(),
    store2 = "test-" + randomUUID(),
    foreignStore = "test-" + randomUUID();
  const order = (id: string, cents = 15000, reward?: string) => ({
    guid: id,
    totalItems: cents,
    totalGrand: cents,
    totalTax: 0,
    totalTips: 0,
    totalSurcharges: 0,
    totalGratuities: 0,
    totalDiscounts: reward ? 500 : 0,
    serviceCharges: [],
    appliedRewards: [],
    items: [
      {
        sku: "FRIES",
        ticketItemGuid: "line",
        quantity: 1,
        unitPrice: cents,
        originalUnitPrice: reward ? 500 : cents,
        modifiers: [],
        appliedRewards: reward
          ? [{ source: "external", guid: reward, discountAmount: 500 }]
          : [],
      },
    ],
  });
  const call = (
    path: string,
    body: any = {},
    location = store,
    signature = randomUUID(),
  ) =>
    processRequest(
      "/v1/" + path,
      { meta: { storeId: location }, memberGuid: member, ...body },
      signature,
    );
  const balance = async () => {
    const r = await pool.query(
      "SELECT state FROM shift4_ledgers WHERE tenant_id=$1",
      [tenant],
    );
    return (
      r.rows[0]?.state.balances.find(
        ([k]: [string, number]) => k === JSON.stringify([tenant, member]),
      )?.[1] / 100
    );
  };
  beforeAll(async () => {
    ({ pool } = await import("@workspace/db"));
    ({ processShift4: processRequest } =
      await import("../src/server/pos/shift4/persistent-service"));
    const express = (await import("express")).default;
    app = express();
    app.use(
      "/api/integrations/shift4",
      (await import("../src/routes/shift4")).default,
    );
    await pool.query(
      "INSERT INTO tenants(id,name,slug) VALUES($1::uuid,'Local test',$1::text),($2::uuid,'Other local test',$2::text)",
      [tenant, other],
    );
    await pool.query(
      "INSERT INTO members(id,tenant_id,name,email,phone) VALUES($1,$2,'Test member','test@example.test','7145550100'),($3,$4,'Other member','other@example.test','7145550100')",
      [member, tenant, foreign, other],
    );
    const rewards = JSON.stringify([
      { id: "fries", name: "Fries", points: 150, sku: "FRIES", kind: "points" },
      {
        id: "beer",
        name: "Mug Club",
        points: 1,
        sku: "BEER",
        kind: "membership",
      },
    ]);
    for (const [s, t] of [
      [store, tenant],
      [store2, tenant],
      [foreignStore, other],
    ])
      await pool.query(
        "INSERT INTO shift4_connections(store_id,tenant_id,enabled,certified,installed,rewards) VALUES($1,$2,true,true,true,$3)",
        [s, t, rewards],
      );
  });
  afterAll(async () => {
    for (const table of [
      "shift4_events",
      "shift4_receipts",
      "shift4_ledgers",
      "shift4_connections",
      "staff_users",
      "members",
    ])
      await pool.query(`DELETE FROM ${table} WHERE tenant_id=ANY($1::uuid[])`, [
        [tenant, other],
      ]);
    await pool.query("DELETE FROM tenants WHERE id=ANY($1::uuid[])", [
      [tenant, other],
    ]);
    await pool.end();
  });
  it("matches real members by phone only inside the mapped tenant", async () => {
    expect(
      await call("user", {
        user: { idType: "phoneNumber", id: "(714)555-0100" },
      }),
    ).toMatchObject({ users: [{ memberGuid: member }] });
    expect(
      await call(
        "user",
        { user: { idType: "phoneNumber", id: "7145550100" } },
        foreignStore,
      ),
    ).toMatchObject({ users: [{ memberGuid: foreign }] });
  });
  it("serializes concurrent duplicate purchases and survives ledger reconstruction", async () => {
    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        call("purchase/submit", { order: order("earned") }),
      ),
    );
    expect(new Set(responses.map((r) => r.providerPurchaseId)).size).toBe(1);
    expect(await balance()).toBe(150);
    await expect(
      call("purchase/submit", { order: order("earned", 15100) }),
    ).rejects.toThrow("PURCHASE_CONFLICT");
  });
  it("does not overspend across two locations and refunds once", async () => {
    const a = await call("rewards", { order: order("a", 500) }),
      b = await call("rewards", { order: order("b", 500) }, store2);
    const results = await Promise.allSettled([
      call("purchase/submit", { order: order("a", 0, a.rewards[0].guid) }),
      call(
        "purchase/submit",
        { order: order("b", 0, b.rewards[0].guid) },
        store2,
      ),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await balance()).toBe(0);
    const winner = results.findIndex((r) => r.status === "fulfilled"),
      purchase = (results[winner] as PromiseFulfilledResult<any>).value;
    await Promise.all(
      Array.from({ length: 4 }, () =>
        call(
          "purchase/void",
          { purchaseGuid: purchase.providerPurchaseId },
          winner === 0 ? store : store2,
        ),
      ),
    );
    expect(await balance()).toBe(150);
  });
  it("keeps replay responses stable and prevents foreign-member spending", async () => {
    const signature = randomUUID(),
      body = { order: order("stable", 500) };
    expect(await call("rewards", body, store, signature)).toEqual(
      await call("rewards", body, store, signature),
    );
    await expect(
      call("purchase/submit", { memberGuid: foreign, order: order("foreign") }),
    ).rejects.toThrow("MEMBER_NOT_FOUND");
  });
  it("rejects inactive locations and records failed operations", async () => {
    await pool.query(
      "UPDATE shift4_connections SET enabled=false WHERE store_id=$1",
      [store2],
    );
    await expect(
      call(
        "user",
        { user: { idType: "phoneNumber", id: "7145550100" } },
        store2,
      ),
    ).rejects.toThrow("LOCATION_NOT_ACTIVE");
    const e = await pool.query(
      "SELECT code FROM shift4_events WHERE tenant_id=$1 AND outcome='failed'",
      [tenant],
    );
    expect(e.rows.map((r: any) => r.code)).toContain("INSUFFICIENT_POINTS");
  });
  it("permits refunds after member deactivation, but no new earning", async () => {
    const purchase = await call("purchase/submit", {
      order: order("inactive-refund", 100),
    });
    await pool.query("UPDATE members SET status='inactive' WHERE id=$1", [
      member,
    ]);
    await call("purchase/void", { purchaseGuid: purchase.providerPurchaseId });
    expect(await balance()).toBe(150);
    await expect(
      call("purchase/submit", { order: order("inactive-new", 100) }),
    ).rejects.toThrow("MEMBER_INACTIVE");
  });
  it("HTTP stays disabled by default, rejects tampering, accepts signed requests", async () => {
    const request = (await import("supertest")).default,
      { shift4Signature } =
        await import("../src/server/pos/shift4/authentication");
    delete process.env.SHIFT4_ENABLED;
    await request(app)
      .post("/api/integrations/shift4/v1/configuration")
      .send({})
      .expect(503);
    process.env.SHIFT4_ENABLED = "true";
    process.env.SHIFT4_CLIENT_ID = "local-test";
    process.env.SHIFT4_CLIENT_SECRET = "test-secret";
    const path = "/api/integrations/shift4/v1/configuration",
      raw = JSON.stringify({ meta: { storeId: store } }),
      timestamp = String(Math.floor(Date.now() / 1000));
    const signature = shift4Signature(
      "local-test",
      "test-secret",
      "POST",
      path,
      Buffer.from(raw),
      timestamp,
    );
    await request(app)
      .post(path)
      .set("Content-Type", "application/json")
      .set("x-access-key", "local-test")
      .set("x-timestamp", timestamp)
      .set("x-signature", signature)
      .send(raw)
      .expect(200);
    await request(app)
      .post(path)
      .set("Content-Type", "application/json")
      .set("x-access-key", "local-test")
      .set("x-timestamp", timestamp)
      .set("x-signature", signature)
      .send("{}")
      .expect(401);
    delete process.env.SHIFT4_ENABLED;
    delete process.env.SHIFT4_CLIENT_ID;
    delete process.env.SHIFT4_CLIENT_SECRET;
  });
  it("protects dashboard and member balances from tenant spoofing", async () => {
    const request = (await import("supertest")).default,
      fullApp = (await import("../src/app")).default;
    const bcrypt = (await import("bcryptjs")).default,
      { tokenHash } = await import("../src/server/member-auth");
    const email = "owner-" + tenant + "@example.test",
      password = randomUUID();
    await pool.query(
      "INSERT INTO staff_users(tenant_id,name,email,role,password_hash) VALUES($1,'Test owner',$2,'owner',$3)",
      [tenant, email, await bcrypt.hash(password, 4)],
    );
    const owner = request.agent(fullApp);
    await owner.post("/api/staff/login").send({ email, password }).expect(200);
    await request(fullApp).get("/api/admin/integrations/shift4").expect(401);
    const result = await owner
      .get("/api/admin/integrations/shift4")
      .set("X-Tenant-Id", other)
      .query({ tenantId: other })
      .expect(200);
    expect(result.body.connections.map((c: any) => c.store_id).sort()).toEqual(
      [store, store2].sort(),
    );
    expect(result.body.events.length).toBeGreaterThan(0);
    await request(fullApp).get("/api/member/points").expect(401);
    const token =
      randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
    await pool.query("UPDATE members SET status='active' WHERE id=$1", [
      member,
    ]);
    await pool.query(
      "INSERT INTO member_sessions(tenant_id,member_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
      [tenant, member, tokenHash(token)],
    );
    const points = await request(fullApp)
      .get("/api/member/points")
      .set("Authorization", "Bearer " + token)
      .set("X-Tenant-Id", other)
      .query({ memberId: foreign, tenantId: other })
      .expect(200);
    expect(points.body.balance).toBe(150);
    expect(points.body.activity.length).toBeGreaterThan(0);
    await owner.post("/api/staff/logout").expect(204);
  });
});