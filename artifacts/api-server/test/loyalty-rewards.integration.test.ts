// Each business sets its own rewards; staff redeem them; guests join from the public join page.
// Synthetic businesses only; no texts or emails leave the sandbox.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import { pool } from "@workspace/db";
import app from "../src/app";
import { baseUrls } from "../src/config/base-urls";
import { cleanRewardList } from "../src/server/loyalty-rewards";

describe("reward list checks", () => {
  it("cleans names, makes ids and refuses bad points", () => {
    const ok = cleanRewardList([{ name: " Free Pint ", points: 100 }, { name: "Free pint", points: 200, active: false }]);
    expect(ok).toEqual({ ok: true, rewards: [
      { key: "free-pint", name: "Free Pint", description: null, points: 100, active: true },
      { key: "free-pint-2", name: "Free pint", description: null, points: 200, active: false },
    ] });
    expect(cleanRewardList([{ name: "Wings", points: 1.5 }]).ok).toBe(false);
    expect(cleanRewardList([{ name: "", points: 10 }]).ok).toBe(false);
    expect(cleanRewardList("nope").ok).toBe(false);
    expect(cleanRewardList(Array.from({ length: 21 }, (_, i) => ({ name: `R${i}`, points: 10 }))).ok).toBe(false);
  });
});

describe.runIf(process.env.CLUB_TEST_DATABASE === "true")("Loyalty rewards and join page", () => {
  const suffix = randomUUID().slice(0, 8), password = "Synthetic-Rewards-2026";
  const origin = new URL(baseUrls.admin).origin;
  let tenant: string, other: string, noPoints: string, member: string, location: string;
  let admin: ReturnType<typeof request.agent>, owner: ReturnType<typeof request.agent>, staff: ReturnType<typeof request.agent>;
  const saved = { ...process.env };
  const setBalance = async (t: string, m: string, points: number) => {
    await pool.query("INSERT INTO shift4_ledgers(tenant_id,state) VALUES($1,$2) ON CONFLICT (tenant_id) DO UPDATE SET state=$2",
      [t, { version: 1, balances: [[JSON.stringify([t, m]), points * 100]], offers: [], purchases: [] }]);
  };

  beforeAll(async () => {
    process.env.DEV_ECHO_AUTH_CODE = "true";
    const hash = await bcrypt.hash(password, 10);
    tenant = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic Tap Room') RETURNING id", ["tap-" + suffix])).rows[0].id;
    other = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic Other Bar') RETURNING id", ["other-" + suffix])).rows[0].id;
    noPoints = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic No Points') RETURNING id", ["np-" + suffix])).rows[0].id;
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      (NULL,$1,'Synthetic admin','platform_admin',$2),($3,$4,'Synthetic owner','owner',$2),($3,$5,'Synthetic bartender','staff',$2)`,
      [`rw-admin-${suffix}@example.test`, hash, tenant, `rw-owner-${suffix}@example.test`, `rw-staff-${suffix}@example.test`]);
    admin = request.agent(app); owner = request.agent(app); staff = request.agent(app);
    for (const [agent, email] of [[admin, `rw-admin-${suffix}@example.test`], [owner, `rw-owner-${suffix}@example.test`], [staff, `rw-staff-${suffix}@example.test`]] as const)
      await agent.post("/api/staff/login").send({ email, password }).expect(200);
    for (const t of [tenant, other]) await admin.put(`/api/platform/tenants/${t}/modules`).send({ points: { enabled: true } }).expect(200);
    location = (await pool.query("INSERT INTO locations(tenant_id,name,kind) VALUES($1,'Main bar','fixed') RETURNING id", [tenant])).rows[0].id;
    member = (await pool.query(
      "INSERT INTO members(tenant_id,name,email,phone,phone_verified_at) VALUES($1,'Synthetic Dana',$2,'+15550004321',now()) RETURNING id",
      [tenant, `dana-${suffix}@example.test`])).rows[0].id;
  });
  afterAll(() => { process.env = saved; });

  it("starts with the starter rewards, unchanged for businesses that never saved", async () => {
    const r = await owner.get("/api/admin/loyalty/rewards").expect(200);
    expect(r.body.starter).toBe(true);
    expect(r.body.rewards.map((x: any) => [x.id, x.points])).toEqual([["fries", 150], ["classic-burger", 300]]);
    expect(r.body.joinUrl).toMatch(new RegExp(`/join/tap-${suffix}$`));
    // The printed counter sign and staff card use the business's name and colors.
    expect(r.body.business.name).toBe("Synthetic Tap Room");
    expect(r.body.business.brand.primary).toMatch(/^#[0-9a-f]{6}$/i);
    expect(r.body.business.brand).toHaveProperty("logoUrl");
    expect(r.body.earnByHand).toBe(true); // no register connected, so staff type the total
    const pub = await request(app).get(`/api/loyalty/tap-${suffix}/join`).expect(200);
    expect(pub.body.brand).toEqual(r.body.business.brand);
  });

  it("lets the owner save rewards; staff cannot", async () => {
    await staff.put("/api/admin/loyalty/rewards").set("Origin", origin).send({ rewards: [] }).expect(403);
    await owner.put("/api/admin/loyalty/rewards").set("Origin", origin).send({ rewards: [{ name: "Free pint", points: 0 }] }).expect(400);
    const r = await owner.put("/api/admin/loyalty/rewards").set("Origin", origin)
      .send({ rewards: [{ name: "Free pint", points: 100, description: "Draft only" }, { name: "Wings", points: 250 }, { id: "fries", name: "Fries", points: 150 }] })
      .expect(200);
    expect(r.body.starter).toBe(false);
    const active = r.body.rewards.filter((x: any) => x.active).map((x: any) => [x.id, x.name, x.points]);
    expect(active).toEqual([["free-pint", "Free pint", 100], ["wings", "Wings", 250], ["fries", "Fries", 150]]);
    // The starter reward left out is kept, switched off, so old history keeps its name.
    expect(r.body.rewards.find((x: any) => x.id === "classic-burger")).toMatchObject({ active: false });
    // Another business is untouched.
    const otherRows = await pool.query("SELECT count(*)::int AS n FROM loyalty_rewards WHERE tenant_id=$1", [other]);
    expect(otherRows.rows[0].n).toBe(0);
  });

  it("redeems only the business's active rewards and names them in history", async () => {
    await setBalance(tenant, member, 400);
    const lookup = await staff.get(`/api/admin/points/members/${member}`).expect(200);
    expect(lookup.body.rewards.map((x: any) => [x.id, x.available])).toEqual([["free-pint", true], ["wings", true], ["fries", true]]);
    await staff.post("/api/admin/points/redeem").set("Origin", origin)
      .send({ memberId: member, rewardId: "classic-burger", locationId: location, idempotencyKey: `rw-old-${suffix}` }).expect(400);
    const ok = await staff.post("/api/admin/points/redeem").set("Origin", origin)
      .send({ memberId: member, rewardId: "wings", locationId: location, idempotencyKey: `rw-wings-${suffix}` }).expect(200);
    expect(ok.body).toMatchObject({ reward: "Wings", points: 250, spendableBalance: 150 });
    // Rename it; history shows the current name.
    await owner.put("/api/admin/loyalty/rewards").set("Origin", origin)
      .send({ rewards: [{ id: "free-pint", name: "Free pint", points: 100 }, { id: "wings", name: "Six wings", points: 250 }] }).expect(200);
    const after = await staff.get(`/api/admin/points/members/${member}`).expect(200);
    expect(after.body.history.find((h: any) => h.reward_id === "wings")?.reward_name).toBe("Six wings");
    expect(after.body.rewards.map((x: any) => x.id)).toEqual(["free-pint", "wings"]);
  });

  it("serves the public join data only for businesses with points", async () => {
    const r = await request(app).get(`/api/loyalty/tap-${suffix}/join`).expect(200);
    expect(r.body).toMatchObject({ tenantId: tenant, name: "Synthetic Tap Room", pointsPerDollar: 1 });
    expect(r.body.rewards.map((x: any) => x.name)).toEqual(["Free pint", "Six wings"]);
    expect(r.body.brand.primary).toMatch(/^#[0-9A-F]{6}$/);
    expect(JSON.stringify(r.body)).not.toMatch(/@|5550004321|password/i); // No member contact details.
    await request(app).get(`/api/loyalty/np-${suffix}/join`).expect(404);
    await request(app).get(`/api/loyalty/no-such-${suffix}/join`).expect(400);
    const page = await request(app).get(`/join/tap-${suffix}`);
    expect([200, 404]).toContain(page.status); // 404 only when the site has not been built.
  });

  it("lets a guest join by email code and get a card with points and rewards", async () => {
    const email = `guest-${suffix}@example.test`;
    const sent = await request(app).post("/api/auth/request-code").set("X-Tenant-Id", tenant).send({ email }).expect(200);
    expect(sent.body.code).toMatch(/^\d{6}$/);
    const verified = await request(app).post("/api/auth/verify-code").set("X-Tenant-Id", tenant)
      .send({ email, code: sent.body.code, deviceLabel: "Join page" }).expect(200);
    const auth = { Authorization: `Bearer ${verified.body.token}` };
    await request(app).patch("/api/me/profile").set(auth).send({ name: "Synthetic Guest" }).expect(200);
    const id = await request(app).get("/api/me/identification").set(auth).expect(200);
    expect(id.body.qrPayload).toMatch(/^tenvo:member:/);
    const points = await request(app).get("/api/member/points").set(auth).expect(200);
    expect(points.body.spendableBalance).toBe(0);
    const catalog = await request(app).get("/api/member/points/catalog").set(auth).expect(200);
    expect(catalog.body.catalog.map((x: any) => [x.name, x.available])).toEqual([["Free pint", false], ["Six wings", false]]);
  });
});
