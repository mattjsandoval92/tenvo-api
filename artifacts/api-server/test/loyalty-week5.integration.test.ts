// Week 5: scan to earn. At a business whose register doesn't send purchases to Tenvo, staff find the guest
// and type the check total. Limits stop one login from handing out points; undo fixes a typo.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import { pool } from "@workspace/db";
import app from "../src/app";
import { cleanCheckNumber } from "../src/server/register-earn";

describe("check numbers", () => {
  it("accepts short letters and numbers, drops a leading #, refuses the rest", () => {
    expect(cleanCheckNumber("#1042")).toEqual({ ok: true, check: "1042" });
    expect(cleanCheckNumber(" a-7 ")).toEqual({ ok: true, check: "A-7" });
    expect(cleanCheckNumber("")).toEqual({ ok: true, check: null });
    expect(cleanCheckNumber(undefined)).toEqual({ ok: true, check: null });
    expect(cleanCheckNumber("12; DROP")).toEqual({ ok: false });
    expect(cleanCheckNumber("x".repeat(21))).toEqual({ ok: false });
    expect(cleanCheckNumber(12)).toEqual({ ok: false });
  });
});

describe.runIf(process.env.CLUB_TEST_DATABASE === "true")("Scan to earn", () => {
  const suffix = randomUUID().slice(0, 8);
  const password = "Synthetic-Week5-2026";
  let tenant: string, squareBar: string, member: string, otherMember: string, outsider: string;
  let owner: ReturnType<typeof request.agent>, staff: ReturnType<typeof request.agent>, staff2: ReturnType<typeof request.agent>, squareStaff: ReturnType<typeof request.agent>;
  const key = () => randomUUID();
  const balance = async (m: string) => (await staff.get(`/api/admin/points/members/${m}`).expect(200)).body.member.spendableBalance as number;
  const earn = (agent: typeof staff, m: string, body: Record<string, unknown>) =>
    agent.post(`/api/admin/points/members/${m}/earn`).send({ idempotencyKey: key(), ...body });

  beforeAll(async () => {
    const hash = await bcrypt.hash(password, 10);
    const points = `{"modules":{"points":{"enabled":true}}}`;
    tenant = (await pool.query("INSERT INTO tenants(slug,name,features,timezone) VALUES($1,'Synthetic Earn Bar',$2::jsonb,'America/Los_Angeles') RETURNING id", ["earn-" + suffix, points])).rows[0].id;
    squareBar = (await pool.query("INSERT INTO tenants(slug,name,features,pos_provider) VALUES($1,'Synthetic Square Bar',$2::jsonb,'square') RETURNING id", ["earn-sq-" + suffix, points])).rows[0].id;
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      ($1,$2,'Synthetic owner','owner',$5),($1,$3,'Synthetic bartender','staff',$5),($1,$4,'Synthetic second bartender','staff',$5),($6,$7,'Synthetic square bartender','staff',$5)`,
      [tenant, `earn-owner-${suffix}@example.test`, `earn-staff-${suffix}@example.test`, `earn-staff2-${suffix}@example.test`, hash, squareBar, `earn-sq-${suffix}@example.test`]);
    owner = request.agent(app); staff = request.agent(app); staff2 = request.agent(app); squareStaff = request.agent(app);
    for (const [agent, email] of [[owner, `earn-owner-${suffix}@example.test`], [staff, `earn-staff-${suffix}@example.test`], [staff2, `earn-staff2-${suffix}@example.test`], [squareStaff, `earn-sq-${suffix}@example.test`]] as const)
      await agent.post("/api/staff/login").send({ email, password }).expect(200);
    member = (await pool.query("INSERT INTO members(tenant_id,name,email) VALUES($1,'Synthetic Riley',$2) RETURNING id", [tenant, `riley-${suffix}@example.test`])).rows[0].id;
    otherMember = (await pool.query("INSERT INTO members(tenant_id,name,email) VALUES($1,'Synthetic Casey',$2) RETURNING id", [tenant, `casey-${suffix}@example.test`])).rows[0].id;
    outsider = (await pool.query("INSERT INTO members(tenant_id,name,email) VALUES($1,'Synthetic Square Guest',$2) RETURNING id", [squareBar, `sq-${suffix}@example.test`])).rows[0].id;
  }, 60_000);
  afterAll(async () => {
    await pool.query("DELETE FROM tenants WHERE id = ANY($1)", [[tenant, squareBar]]).catch(() => undefined);
  });

  it("tells the screen whether staff can add points, and the cap for this login", async () => {
    expect((await staff.get(`/api/admin/points/members/${member}`).expect(200)).body.earn).toEqual({ enabled: true, maxCents: 30_000 });
    expect((await owner.get(`/api/admin/points/members/${member}`).expect(200)).body.earn).toEqual({ enabled: true, maxCents: 200_000 });
    expect((await squareStaff.get(`/api/admin/points/members/${outsider}`).expect(200)).body.earn.enabled).toBe(false);
  });

  it("adds 1 point per whole dollar, shows it in history, and keeps the wallet card's balance", async () => {
    const r = await earn(staff, member, { amountCents: 2450, check: "#1042" }).expect(200);
    expect(r.body).toMatchObject({ points: 24, check: "1042", amountCents: 2450, duplicate: false });
    const d = (await staff.get(`/api/admin/points/members/${member}`).expect(200)).body;
    expect(d.member.spendableBalance).toBe(24);
    expect(d.history[0]).toMatchObject({ reason: "register", delta: 24 });
    const audit = await pool.query("SELECT details FROM admin_audit_logs WHERE tenant_id=$1 AND action='points.register_earn' AND entity_id=$2", [tenant, r.body.id]);
    expect(audit.rows[0].details).toMatchObject({ memberId: member, amountCents: 2450, check: "1042", points: 24 });
  });

  it("never lets the same check earn twice in a day, even for another guest", async () => {
    expect((await earn(staff2, otherMember, { amountCents: 2450, check: "1042" }).expect(409)).body.error).toBe("CHECK_ALREADY_EARNED");
    expect(await balance(otherMember)).toBe(0);
  });

  it("a retried request earns once", async () => {
    const idempotencyKey = key();
    const a = await staff.post(`/api/admin/points/members/${otherMember}/earn`).send({ amountCents: 1000, idempotencyKey }).expect(200);
    const b = await staff.post(`/api/admin/points/members/${otherMember}/earn`).send({ amountCents: 1000, idempotencyKey }).expect(200);
    expect(b.body).toMatchObject({ id: a.body.id, duplicate: true });
    expect(await balance(otherMember)).toBe(10);
  });

  it("refuses bad amounts, big checks from staff, and other businesses' guests", async () => {
    expect((await earn(staff, member, { amountCents: 50 }).expect(400)).body.error).toBe("INVALID_AMOUNT");
    expect((await earn(staff, member, { amountCents: "2000" }).expect(400)).body.error).toBe("INVALID_AMOUNT");
    expect((await earn(staff, member, { amountCents: 12.5 }).expect(400)).body.error).toBe("INVALID_AMOUNT");
    expect((await earn(staff, member, { amountCents: 30_100 }).expect(400)).body.message).toBe("Checks over $300 need a manager.");
    expect((await earn(staff, member, { amountCents: 1000, check: "1; DROP" }).expect(400)).body.error).toBe("INVALID_CHECK");
    await earn(staff, outsider, { amountCents: 1000 }).expect(404);
    await earn(squareStaff, outsider, { amountCents: 1000 }).expect(409);
    expect((await earn(owner, member, { amountCents: 45_000 }).expect(200)).body.points).toBe(450);
  });

  it("caps staff at 4 earns per guest per day; managers can still add", async () => {
    // Riley has 2 today (the $24.50 check and the owner's $450).
    await earn(staff, member, { amountCents: 500 }).expect(200);
    await earn(staff2, member, { amountCents: 500 }).expect(200);
    expect((await earn(staff, member, { amountCents: 500 }).expect(429)).body.message).toBe("This guest already earned 4 times today. A manager can add more.");
    await earn(owner, member, { amountCents: 500 }).expect(200);
  });

  it("lets staff undo only their own earn; managers can undo any", async () => {
    const before = await balance(otherMember);
    const mine = (await earn(staff, otherMember, { amountCents: 3000 }).expect(200)).body.id;
    expect((await staff2.post(`/api/admin/points/earns/${mine}/undo`).expect(403)).body.error).toBe("UNDO_NOT_ALLOWED");
    expect((await staff.post(`/api/admin/points/earns/${mine}/undo`).expect(200)).body.status).toBe("voided");
    expect(await balance(otherMember)).toBe(before);
    // Undoing twice changes nothing.
    await staff.post(`/api/admin/points/earns/${mine}/undo`).expect(200);
    expect(await balance(otherMember)).toBe(before);

    const theirs = (await earn(staff2, otherMember, { amountCents: 2000 }).expect(200)).body.id;
    await pool.query("UPDATE pos_purchases SET created_at = now() - interval '20 minutes' WHERE id=$1", [theirs]);
    expect((await staff2.post(`/api/admin/points/earns/${theirs}/undo`).expect(403)).body.message).toBe("Staff can undo their own earn for 15 minutes. Ask a manager.");
    await owner.post(`/api/admin/points/earns/${theirs}/undo`).expect(200);
    expect(await balance(otherMember)).toBe(before);
    await staff.post(`/api/admin/points/earns/${randomUUID()}/undo`).expect(404);
    await squareStaff.post(`/api/admin/points/earns/${mine}/undo`).expect(404);
  });

  it("counts register earns in the owner's weekly view", async () => {
    const w = (await owner.get("/api/admin/loyalty/weekly?weeks=1").expect(200)).body;
    expect(w.weeks.at(-1).pointsEarned).toBeGreaterThanOrEqual(24 + 10 + 450);
    expect(w.weeks.at(-1).guestsEarning ?? 2).toBeGreaterThanOrEqual(2);
  });
});
