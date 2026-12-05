// Features come from each business's module settings, never from its name. A second club business,
// set up only through the platform admin's module switch, gets the same club features Hammer Burger has.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import { pool } from "@workspace/db";
import app from "../src/app";
import { backfillLegacyModules, clubPreset, hasModule, loadTenantModules } from "../src/server/tenant-modules";
import { LEGACY_HAMMER_MODULES, parseModules, planMatches } from "../src/server/tenant-module-config";
import { benefits } from "../src/routes/launch-features";
import { getTapPassOwnerBillingStatus } from "../src/server/services/owner-stripe-billing";
import { installHammerClubTiers } from "../src/server/services/club-tiers";

describe.runIf(process.env.CLUB_TEST_DATABASE === "true")("per-business modules", () => {
  const suffix = randomUUID().slice(0, 8), password = "Synthetic-Modules-2026";
  let second: string, plain: string, memberId: string;
  let admin: ReturnType<typeof request.agent>, owner: ReturnType<typeof request.agent>;
  const setModules = (id: string, body: object) => admin.put(`/api/platform/tenants/${id}/modules`).send(body);

  beforeAll(async () => {
    expect((await pool.query("SELECT current_database() AS name")).rows[0].name).toMatch(/^tenvo_cbt_test_[a-f0-9]{32}$/);
    const hash = await bcrypt.hash(password, 10);
    second = (await pool.query("INSERT INTO tenants(slug,name,operating_mode) VALUES($1,'Synthetic Second Club','club') RETURNING id", ["second-club-" + suffix])).rows[0].id;
    plain = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic Core Only') RETURNING id", ["core-only-" + suffix])).rows[0].id;
    await pool.query(
      `INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES (NULL,$1,'Synthetic platform admin','platform_admin',$3),($2,$4,'Synthetic second owner','owner',$3)`,
      [`modules-admin-${suffix}@example.test`, second, hash, `modules-owner-${suffix}@example.test`],
    );
    memberId = (await pool.query("INSERT INTO members(tenant_id,name,email) VALUES($1,'Synthetic club member',$2) RETURNING id", [second, `member-${suffix}@example.test`])).rows[0].id;
    const plan = (await pool.query("INSERT INTO plans(tenant_id,program,name,price_cents,billing_cadence,active) VALUES($1,'club','Pint Club',1200,'monthly',true) RETURNING id", [second])).rows[0].id;
    await pool.query(
      `INSERT INTO memberships(tenant_id,member_id,plan_id,status,payment_source,current_period_start,current_period_end,consecutive_periods)
       VALUES($1,$2,$3,'active','comp',now()-interval '1 day',now()+interval '1 month',1)`,
      [second, memberId, plan],
    );
    admin = request.agent(app); owner = request.agent(app);
    await admin.post("/api/staff/login").send({ email: `modules-admin-${suffix}@example.test`, password }).expect(200);
    await owner.post("/api/staff/login").send({ email: `modules-owner-${suffix}@example.test`, password }).expect(200);
  });

  it("reads missing or malformed settings as everything off", () => {
    const off = parseModules(undefined);
    expect([off.club.enabled, off.points.enabled, off.square.enabled, off.shift4.enabled]).toEqual([false, false, false, false]);
    expect(parseModules({ club: { enabled: true, preset: "unknown-pack", benefits: [{ key: "BAD KEY", title: "x", kind: "monthly" }] } }).club)
      .toEqual({ enabled: true, preset: null, sandboxCheckout: false, benefits: [] });
    expect(planMatches("Hammer Head VIP (Paid)", ["VIP"])).toBe(true);
    expect(planMatches("Mug Club (Paid)", ["Burger Club", "Hammer Head", "VIP"])).toBe(false);
  });

  it("starts a new business with core only", async () => {
    expect(await hasModule(plain, "club")).toBe(false);
    expect(await hasModule(plain, "points")).toBe(false);
    expect((await owner.get("/api/staff/me").expect(200)).body.modules).toEqual([]);
    await expect(getTapPassOwnerBillingStatus(second)).rejects.toMatchObject({ code: "CLUB_MODULE_REQUIRED" });
    expect(await benefits(pool, second, memberId)).toEqual([]);
  });

  it("only a platform administrator can switch modules", async () => {
    await owner.put(`/api/platform/tenants/${second}/modules`).send({ points: { enabled: true } }).expect(403);
    await request(app).put(`/api/platform/tenants/${second}/modules`).send({ points: { enabled: true } }).expect(401);
    await setModules(second, { club: { enabled: true, preset: "not-a-pack" } }).expect(400);
    await setModules(randomUUID(), { points: { enabled: true } }).expect(404);
  });

  it("gives a second club business club billing, benefits and points through its modules", async () => {
    const r = await setModules(second, {
      club: { enabled: true, benefits: [{ key: "pint_of_month", title: "Pint of the month", description: "One pint a month.", kind: "monthly", plans: ["Pint Club"] }] },
      points: { enabled: true },
    }).expect(200);
    expect(r.body.modules.club).toMatchObject({ enabled: true, preset: null });
    expect((await owner.get("/api/staff/me").expect(200)).body.modules).toEqual(["club", "points"]);
    const status = await getTapPassOwnerBillingStatus(second);
    expect(status).toHaveProperty("mode");
    expect((await benefits(pool, second, memberId)).map((b: { key: string }) => b.key)).toEqual(["pint_of_month"]);
    expect(await hasModule(second, "points")).toBe(true);
    const listed = (await admin.get("/api/platform/tenants").expect(200)).body.tenants.find((t: { id: string }) => t.id === second);
    expect(listed.modules).toEqual(["club", "points"]);
  });

  it("switches the Shopify module on and off without touching the others", async () => {
    const before = (await owner.get("/api/staff/me").expect(200)).body.modules as string[];
    expect(before).not.toContain("shopify");
    await setModules(second, { shopify: { enabled: true } }).expect(200);
    expect((await owner.get("/api/staff/me").expect(200)).body.modules).toEqual([...before, "shopify"]);
    await setModules(second, { shopify: { enabled: false } }).expect(200);
    expect((await owner.get("/api/staff/me").expect(200)).body.modules).toEqual(before);
    await setModules(second, { shopify: { enabled: "yes" } }).expect(400);
  });

  it("keeps Hammer content packs to businesses that use them", async () => {
    expect(await clubPreset(second)).toBeNull();
    expect((await owner.get("/api/admin/club/plans").expect(200)).body.templatePack).toBeNull();
    await expect(installHammerClubTiers(second)).rejects.toMatchObject({ code: "CLUB_TIER_TENANT_NOT_ALLOWED" });
    await owner.post("/api/admin/events/samples").send({}).expect(403);
  });

  it("changes only the modules sent and turns features off again", async () => {
    await setModules(second, { points: { enabled: false } }).expect(200);
    const loaded = await loadTenantModules(second);
    expect(loaded?.modules.club.enabled).toBe(true);
    expect(loaded?.modules.club.benefits).toHaveLength(1);
    expect(loaded?.modules.points.enabled).toBe(false);
    await setModules(second, { club: { enabled: false } }).expect(200);
    expect(await benefits(pool, second, memberId)).toEqual([]);
    await expect(getTapPassOwnerBillingStatus(second)).rejects.toMatchObject({ code: "CLUB_MODULE_REQUIRED" });
  });

  it("an owner's settings save cannot switch modules", async () => {
    await setModules(second, { points: { enabled: true } }).expect(200);
    await owner.patch("/api/admin/settings").send({ features: { modules: { club: { enabled: true, preset: "hammer" } }, catalog: true } }).expect(403);
    const loaded = await loadTenantModules(second);
    expect(loaded?.modules.club.enabled).toBe(false);
    expect(loaded?.modules.points.enabled).toBe(true);
  });

  it("lets owners change business details only, and Tenvo change the program", async () => {
    const before = (await pool.query("SELECT operating_mode, tabs, vocabulary FROM tenants WHERE id=$1", [second])).rows[0];
    for (const body of [{ operatingMode: "loyalty" }, { vocabulary: { member: "Regular" } }, { tabs: ["home"] }, { orderingMode: "square" }, { name: "Renamed", operatingMode: "loyalty" }]) {
      const r = await owner.patch("/api/admin/settings").send(body).expect(403);
      expect(r.body.error).toBe("PLATFORM_MANAGED_SETTING");
    }
    expect((await pool.query("SELECT name, operating_mode, tabs, vocabulary FROM tenants WHERE id=$1", [second])).rows[0]).toMatchObject({ name: "Synthetic Second Club", ...before });
    await owner.patch("/api/admin/settings").send({ name: "Synthetic Second Club Co", homeLayout: "catalog_first" }).expect(200);
    await owner.patch("/api/admin/settings").send({ name: "x" }).expect(400);
    await owner.patch("/api/admin/settings").send({}).expect(400);
    const shown = (await owner.get("/api/admin/settings").expect(200)).body.settings;
    expect(shown).toMatchObject({ name: "Synthetic Second Club Co", homeLayout: "catalog_first", operatingMode: "club", modules: ["points"] });
    expect(shown).not.toHaveProperty("vocabulary");

    await owner.get(`/api/platform/tenants/${second}/settings`).expect(403);
    await owner.put(`/api/platform/tenants/${second}/settings`).send({ operatingMode: "loyalty" }).expect(403);
    await admin.put(`/api/platform/tenants/${second}/settings`).send({ operatingMode: "nope" }).expect(400);
    await admin.put(`/api/platform/tenants/${second}/settings`).send({ name: "Not here" }).expect(400);
    await admin.put(`/api/platform/tenants/${randomUUID()}/settings`).send({ tabs: [] }).expect(404);
    const saved = (await admin.put(`/api/platform/tenants/${second}/settings`).send({
      operatingMode: "loyalty", vocabulary: { member: "Regular" }, tabs: ["home", "card"], orderingMode: "manual", flags: { catalog: true },
    }).expect(200)).body.settings;
    expect(saved).toEqual({ operatingMode: "loyalty", vocabulary: { member: "Regular" }, flags: { catalog: true }, tabs: ["home", "card"], orderingMode: "manual" });
    expect((await admin.get(`/api/platform/tenants/${second}/settings`).expect(200)).body.settings).toEqual(saved);
    expect((await owner.get("/api/staff/me").expect(200)).body.operatingMode).toBe("loyalty");
    // Flags never touch module settings.
    expect((await loadTenantModules(second))?.modules.points.enabled).toBe(true);
    const audit = await pool.query("SELECT details FROM admin_audit_logs WHERE tenant_id=$1 AND action='tenant.settings_updated'", [second]);
    expect(audit.rows).toHaveLength(1);
    await admin.put(`/api/platform/tenants/${second}/settings`).send({ operatingMode: "club" }).expect(200);
  });

  it("moves the legacy business into module settings once, without overwriting later changes", async () => {
    const inserted = (await pool.query(
      "INSERT INTO tenants(slug,name,operating_mode) VALUES('hammer-burger','Synthetic legacy fixture','club') ON CONFLICT(slug) DO NOTHING RETURNING id",
    )).rows[0]?.id as string | undefined;
    const legacy = inserted ?? (await pool.query("UPDATE tenants SET features=features-'modules' WHERE slug='hammer-burger' RETURNING id")).rows[0].id;
    await backfillLegacyModules();
    expect((await loadTenantModules(legacy))?.modules).toEqual(parseModules(LEGACY_HAMMER_MODULES));
    await setModules(legacy, { points: { enabled: false } }).expect(200);
    await backfillLegacyModules();
    expect((await loadTenantModules(legacy))?.modules.points.enabled).toBe(false);
    expect(await clubPreset(legacy)).toBe("hammer");
    // Leave the slug free for suites that create their own Hammer fixture.
    if (inserted) {
      await pool.query("DELETE FROM admin_audit_logs WHERE tenant_id=$1", [legacy]);
      await pool.query("DELETE FROM tenants WHERE id=$1", [legacy]);
    }
  });
});
