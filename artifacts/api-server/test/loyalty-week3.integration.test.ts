// Week 3: staff find a guest by scanning their card or typing the 4-digit staff code, then redeem;
// owners see joins, returning guests, points and redemptions week by week.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import { pool } from "@workspace/db";
import app from "../src/app";
import { scannedToken } from "../src/routes/purchase-points";
import { getOrCreateMemberIdentification } from "../src/server/services/member-identification";

describe("scanned card tokens", () => {
  const token = "a".repeat(40);
  it("accepts the card's QR or the bare token, nothing else", () => {
    expect(scannedToken(`tenvo:member:${token}`)).toBe(token);
    expect(scannedToken(` ${token} `)).toBe(token);
    expect(scannedToken(`tenvo:event:${token}`)).toBeUndefined();
    expect(scannedToken("tenvo:member:short")).toBeUndefined();
    expect(scannedToken(`tenvo:member:${token}' OR 1=1`)).toBeUndefined();
    expect(scannedToken(42)).toBeUndefined();
  });
});

describe.runIf(process.env.CLUB_TEST_DATABASE === "true")("Scan to redeem and the weekly view", () => {
  const suffix = randomUUID().slice(0, 8);
  const password = "Synthetic-Week3-2026";
  const saved = { ...process.env };
  let tenant: string, other: string, noPoints: string, location: string, member: string, otherMember: string;
  let code: string, qr: string, otherCode: string;
  let owner: ReturnType<typeof request.agent>, staff: ReturnType<typeof request.agent>, busy: ReturnType<typeof request.agent>, plainOwner: ReturnType<typeof request.agent>;
  const setBalance = async (points: number) => {
    await pool.query("INSERT INTO shift4_ledgers(tenant_id,state) VALUES($1,$2) ON CONFLICT (tenant_id) DO UPDATE SET state=$2",
      [tenant, { version: 1, balances: [[JSON.stringify([tenant, member]), points * 100]], offers: [], purchases: [] }]);
  };

  beforeAll(async () => {
    const hash = await bcrypt.hash(password, 10);
    const points = `{"modules":{"points":{"enabled":true}}}`;
    tenant = (await pool.query("INSERT INTO tenants(slug,name,features) VALUES($1,'Synthetic Scan Bar',$2::jsonb) RETURNING id", ["scan-" + suffix, points])).rows[0].id;
    other = (await pool.query("INSERT INTO tenants(slug,name,features) VALUES($1,'Synthetic Other Bar',$2::jsonb) RETURNING id", ["scan-other-" + suffix, points])).rows[0].id;
    noPoints = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic No Points') RETURNING id", ["scan-np-" + suffix])).rows[0].id;
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      ($1,$2,'Synthetic owner','owner',$5),($1,$3,'Synthetic bartender','staff',$5),($1,$4,'Synthetic busy bartender','staff',$5),($6,$7,'Synthetic plain owner','owner',$5)`,
      [tenant, `scan-owner-${suffix}@example.test`, `scan-staff-${suffix}@example.test`, `scan-busy-${suffix}@example.test`, hash, noPoints, `scan-np-${suffix}@example.test`]);
    owner = request.agent(app); staff = request.agent(app); busy = request.agent(app); plainOwner = request.agent(app);
    for (const [agent, email] of [[owner, `scan-owner-${suffix}@example.test`], [staff, `scan-staff-${suffix}@example.test`], [busy, `scan-busy-${suffix}@example.test`], [plainOwner, `scan-np-${suffix}@example.test`]] as const)
      await agent.post("/api/staff/login").send({ email, password }).expect(200);
    location = (await pool.query("INSERT INTO locations(tenant_id,name,kind) VALUES($1,'Main bar','fixed') RETURNING id", [tenant])).rows[0].id;
    member = (await pool.query("INSERT INTO members(tenant_id,name,email) VALUES($1,'Synthetic Jordan',$2) RETURNING id", [tenant, `jordan-${suffix}@example.test`])).rows[0].id;
    otherMember = (await pool.query("INSERT INTO members(tenant_id,name,email) VALUES($1,'Synthetic Elsewhere',$2) RETURNING id", [other, `else-${suffix}@example.test`])).rows[0].id;
    const id = await getOrCreateMemberIdentification(tenant, member);
    code = id.lookupCode; qr = `tenvo:member:${id.qrToken}`;
    otherCode = (await getOrCreateMemberIdentification(other, otherMember)).lookupCode;
    await setBalance(320);
  }, 60_000);
  afterAll(() => { process.env = saved; });

  it("finds the guest from the 4-digit staff code, the scanned QR, or the bare token", async () => {
    for (const query of [`code=${code}`, `qr=${encodeURIComponent(qr)}`, `qr=${qr.slice("tenvo:member:".length)}`]) {
      const r = await staff.get(`/api/admin/points/lookup?${query}`).expect(200);
      expect(r.body.member).toMatchObject({ id: member, name: "Synthetic Jordan", spendableBalance: 320 });
      expect(r.body.rewards.filter((x: any) => x.available).map((x: any) => x.id)).toEqual(["fries", "classic-burger"]);
    }
  });

  it("says clearly when a code or card doesn't match, and never crosses businesses", async () => {
    expect((await staff.get("/api/admin/points/lookup?code=12a4").expect(400)).body.message).toBe("Staff codes are 4 digits.");
    expect((await staff.get("/api/admin/points/lookup?qr=tenvo:event:abc").expect(400)).body.message).toBe("That code isn't a member card.");
    expect((await staff.get(`/api/admin/points/lookup?qr=tenvo:member:${"z".repeat(40)}`).expect(404)).body.message).toBe("That card isn't for a member here.");
    if (otherCode !== code) {
      expect((await staff.get(`/api/admin/points/lookup?code=${otherCode}`).expect(404)).body.message).toBe("No member has that staff code.");
    }
  });

  it("scan, then redeem the ready reward in the same visit", async () => {
    const found = await staff.get(`/api/admin/points/lookup?qr=${encodeURIComponent(qr)}`).expect(200);
    const r = await staff.post("/api/admin/points/redeem")
      .send({ memberId: found.body.member.id, rewardId: "fries", locationId: location, idempotencyKey: randomUUID() }).expect(200);
    expect(r.body).toMatchObject({ reward: "Fries", points: 150, spendableBalance: 170 });
    const again = await staff.get(`/api/admin/points/lookup?code=${code}`).expect(200);
    expect(again.body.rewards.filter((x: any) => x.available).map((x: any) => x.id)).toEqual(["fries"]);
  });

  it("shows the owner this week next to the weeks before", async () => {
    // One visit last week and one this week: Jordan is a returning guest this week.
    await pool.query(`INSERT INTO pos_purchases(tenant_id,provider,external_id,member_id,amount_cents,eligible_cents,occurred_at,status,points_units)
      VALUES ($1,'square',$2,$3,1800,1800,now() - interval '7 days','applied',1800),
             ($1,'square',$4,$3,2400,2400,now(),'applied',2400)`, [tenant, `last-${suffix}`, member, `now-${suffix}`]);
    const r = await owner.get("/api/admin/loyalty/weekly").expect(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.body.timezone).toBe("UTC");
    expect(r.body.members).toBe(1);
    expect(r.body.weeks).toHaveLength(8);
    const [before, now] = r.body.weeks.slice(-2);
    expect(new Date(`${now.week}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(now).toMatchObject({ joins: 1, guestsEarning: 1, returningGuests: 1, pointsEarned: 24, redemptions: 1, pointsRedeemed: 150 });
    expect(before).toMatchObject({ guestsEarning: 1, returningGuests: 0, pointsEarned: 18, redemptions: 0 });
    expect(typeof now.walletCards).toBe("number");
    expect(r.body.topRewards).toEqual([{ id: "fries", name: "Fries", count: 1 }]);
    expect((await owner.get("/api/admin/loyalty/weekly?weeks=100").expect(200)).body.weeks).toHaveLength(26);
  });

  it("keeps the weekly view to managers of businesses with points", async () => {
    await staff.get("/api/admin/loyalty/weekly").expect(403);
    await plainOwner.get("/api/admin/loyalty/weekly").expect(404);
  });

  it("slows down anyone guessing staff codes", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 45; i += 1) statuses.push((await busy.get(`/api/admin/points/lookup?code=${String(i).padStart(4, "0")}`)).status);
    expect(statuses).toContain(429);
    // Phone and email lookups aren't counted.
    expect((await busy.get(`/api/admin/points/lookup?email=jordan-${suffix}@example.test`)).status).toBe(200);
  });
});
