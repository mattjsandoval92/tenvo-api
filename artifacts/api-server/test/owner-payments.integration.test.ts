import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { pool } from "@workspace/db";
const mocks = vi.hoisted(() => ({ client: vi.fn() }));
vi.mock("../src/server/stripe-client", async importOriginal => ({
  ...await importOriginal<typeof import("../src/server/stripe-client")>(),
  getStripeClient: mocks.client,
}));
import app from "../src/app";
import { seedSynthetic } from "../src/cbt/synthetic";

describe.runIf(process.env.PAYMENTS_TEST_DATABASE === "true")("owner payments real session/tenant boundaries (isolated DB only)", () => {
  let fixture: Awaited<ReturnType<typeof seedSynthetic>>, otherTenant: string;
  let owner: ReturnType<typeof request.agent>, manager: ReturnType<typeof request.agent>, staff: ReturnType<typeof request.agent>, other: ReturnType<typeof request.agent>, platform: ReturnType<typeof request.agent>;
  beforeAll(async () => {
    if (!/^tenvo_cbt_test_[a-f0-9]{32}$/.test(new URL(process.env.DATABASE_URL!).pathname.slice(1))) throw Error("Disposable database required");
    fixture = await seedSynthetic();
    otherTenant = (await pool.query("INSERT INTO tenants(slug,name,operating_mode) VALUES($1,'Synthetic payments other','club') RETURNING id", ["payments-other-" + randomUUID()])).rows[0].id;
    const hash = (await pool.query("SELECT password_hash FROM staff_users WHERE id=$1", [fixture.owner.id])).rows[0].password_hash;
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      ($1,'payments-manager@example.test','Synthetic manager','manager',$3),
      ($2,'payments-other@example.test','Synthetic owner','owner',$3),
      (NULL,'payments-platform@example.test','Synthetic platform','platform_admin',$3)`, [fixture.tenant, otherTenant, hash]);
    await pool.query("UPDATE tenants SET stripe_account_id='acct_syntheticOwned' WHERE id=$1", [fixture.tenant]);
    await pool.query("UPDATE memberships SET payment_source='stripe',stripe_account_id='acct_syntheticOwned',external_subscription_id='sub_syntheticOwned' WHERE tenant_id=$1", [fixture.tenant]);
    mocks.client.mockResolvedValue({
      accounts: { retrieve: vi.fn(async () => ({ id: "acct_syntheticOwned" })) },
      invoices: { list: vi.fn(async () => ({ data: [{ id: "in_syntheticOwned", number: "SYNTH-01", created: 1793577600, livemode: false, currency: "usd", amount_due: 0, amount_paid: 0, amount_remaining: 0, status: "paid", attempted: false, attempt_count: 0, parent: { subscription_details: { subscription: "sub_syntheticOwned" } }, status_transitions: {}, hosted_invoice_url: null }], has_more: false })) },
    });
    owner = request.agent(app); staff = request.agent(app); manager = request.agent(app); other = request.agent(app); platform = request.agent(app);
    for (const [agent, email] of [[owner, "cbt-owner@example.test"], [staff, "cbt-staff@example.test"], [manager, "payments-manager@example.test"], [other, "payments-other@example.test"], [platform, "payments-platform@example.test"]] as const)
      await agent.post("/api/staff/login").send({ email, password: "Synthetic-Cold-Beer-Only-2026" }).expect(200);
  });
  afterAll(async () => { await pool.end(); });
  const route = "/api/admin/payments?from=2026-11-01&to=2026-11-30";
  it("requires a staff session and rejects managers/staff", async () => {
    await request(app).get(route).expect(401);
    await staff.get(route).expect(403);
    await manager.get(route).expect(403);
  });
  it("returns only the authenticated owner's mapped subscription", async () => {
    const r = await owner.get(route).expect(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.body.payments).toHaveLength(1);
    expect(r.body.payments[0]).toMatchObject({ subscriptionId: "sub_syntheticOwned", member: { id: fixture.members[0].id } });
  });
  it("does not let another tenant's owner read that merchant via headers", async () => {
    const r = await other.get(route).set("x-tenant-id", fixture.tenant).expect(200);
    expect(r.body.availability).toBe("not_linked");
    expect(r.body.payments).toEqual([]);
  });
  it("retains the exact October Refunded selection even when Stripe is not linked", async () => {
    const r = await other.get("/api/admin/payments?from=2026-10-01&to=2026-10-31&status=refunded").expect(200);
    expect(r.body).toMatchObject({ availability: "not_linked", from: "2026-10-01", to: "2026-10-31", status: "refunded", payments: [], totals: [] });
  });
  it("rejects tenant/account/subscription overrides rather than trusting query parameters", async () => {
    for (const suffix of ["tenantId=" + fixture.tenant, "accountId=acct_syntheticOwned", "subscriptionId=sub_syntheticOwned"])
      await other.get(route + "&" + suffix).expect(400);
  });
  it("requires a selected tenant for platform admins, and switches context safely", async () => {
    await platform.get(route).expect(403);
    await platform.post("/api/staff/switch-tenant").send({ tenantId: fixture.tenant }).expect(204);
    expect((await platform.get(route).expect(200)).body.payments).toHaveLength(1);
    await platform.post("/api/staff/switch-tenant").send({ tenantId: otherTenant }).expect(204);
    expect((await platform.get(route).expect(200)).body.payments).toEqual([]);
  });
  it("rejects unsupported mutations and does not change existing membership rows", async () => {
    const before = (await pool.query("SELECT to_jsonb(m) AS row FROM memberships m ORDER BY id")).rows;
    for (const method of ["post", "put", "patch", "delete"] as const) await owner[method]("/api/admin/payments").send({ refund: true }).expect(404);
    await owner.get(route).expect(200);
    expect((await pool.query("SELECT to_jsonb(m) AS row FROM memberships m ORDER BY id")).rows).toEqual(before);
  });
  it("reduces provider failures to a safe response without leaking credentials", async () => {
    mocks.client.mockRejectedValueOnce(Error("DO_NOT_EXPOSE_PROVIDER_SECRET"));
    const r = await owner.get(route).expect(503);
    expect(r.body.error).toBe("PAYMENTS_PROVIDER_UNAVAILABLE");
    expect(JSON.stringify(r.body)).not.toContain("DO_NOT_EXPOSE");
  });
});
