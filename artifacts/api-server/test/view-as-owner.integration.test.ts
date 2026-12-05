// "View as owner": a platform administrator works in a business exactly as its owner does, including
// making changes on their behalf. Tenvo-only tools stay closed until they exit; every change is audit logged.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import { pool } from "@workspace/db";
import app from "../src/app";

describe.runIf(process.env.CLUB_TEST_DATABASE === "true")("view as owner", () => {
  const suffix = randomUUID().slice(0, 8), password = "Synthetic-ViewAs-2026";
  let tenant: string;
  let admin: ReturnType<typeof request.agent>, owner: ReturnType<typeof request.agent>;
  const audit = async (action: string) =>
    (await pool.query("SELECT count(*)::int AS n FROM admin_audit_logs WHERE tenant_id=$1 AND action=$2", [tenant, action])).rows[0].n;

  beforeAll(async () => {
    expect((await pool.query("SELECT current_database() AS name")).rows[0].name).toMatch(/^tenvo_cbt_test_[a-f0-9]{32}$/);
    const hash = await bcrypt.hash(password, 10);
    tenant = (await pool.query(
      `INSERT INTO tenants(slug,name,features) VALUES($1,'Synthetic View Client',$2::jsonb) RETURNING id`,
      ["view-client-" + suffix, JSON.stringify({ modules: { points: { enabled: true } }, adminSections: ["members", "settings"] })],
    )).rows[0].id;
    await pool.query(
      `INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES (NULL,$1,'Synthetic platform admin','platform_admin',$3),($2,$4,'Synthetic view owner','owner',$3)`,
      [`viewas-admin-${suffix}@example.test`, tenant, hash, `viewas-owner-${suffix}@example.test`],
    );
    admin = request.agent(app); owner = request.agent(app);
    await admin.post("/api/staff/login").send({ email: `viewas-admin-${suffix}@example.test`, password }).expect(200);
    await owner.post("/api/staff/login").send({ email: `viewas-owner-${suffix}@example.test`, password }).expect(200);
  });

  it("lists what the client page needs to show the owner's menu", async () => {
    const listed = (await admin.get("/api/platform/tenants").expect(200)).body.tenants.find((t: { id: string }) => t.id === tenant);
    expect(listed).toMatchObject({ operating_mode: "loyalty", modules: ["points"], admin_sections: ["members", "settings"] });
    expect(listed).not.toHaveProperty("features");
  });

  it("only lets a platform administrator start it, and only as an owner", async () => {
    await owner.post("/api/staff/switch-tenant").send({ tenantId: tenant, viewAs: "owner" }).expect(403);
    await admin.post("/api/staff/switch-tenant").send({ tenantId: tenant, viewAs: "staff" }).expect(400);
    await admin.post("/api/staff/switch-tenant").send({ tenantId: randomUUID(), viewAs: "owner" }).expect(400);
  });

  it("shows the owner's dashboard and lets the administrator make the owner's changes", async () => {
    await admin.post("/api/staff/switch-tenant").send({ tenantId: tenant, viewAs: "owner" }).expect(204);
    expect(await audit("tenant.viewed_as_owner")).toBe(1);
    const me = (await admin.get("/api/staff/me").expect(200)).body;
    expect(me).toMatchObject({ staff: { role: "owner" }, viewingAs: "owner", tenantId: tenant, tenantName: "Synthetic View Client", modules: ["points"], adminSections: ["members", "settings"] });

    // Owner pages read normally.
    expect((await admin.get("/api/admin/settings").expect(200)).body.settings.name).toBe("Synthetic View Client");

    // Changes an owner could make go through, and each one is audit logged.
    await admin.patch("/api/admin/settings").send({ name: "Changed While Viewing" }).expect(200);
    expect((await pool.query("SELECT name FROM tenants WHERE id=$1", [tenant])).rows[0].name).toBe("Changed While Viewing");
    await new Promise((r) => setTimeout(r, 200));
    const logged = (await pool.query("SELECT details FROM admin_audit_logs WHERE tenant_id=$1 AND action='owner_view.change'", [tenant])).rows;
    expect(logged.map((r) => r.details)).toContainEqual(expect.objectContaining({ method: "PATCH", path: "/api/admin/settings" }));
    await admin.patch("/api/admin/settings").send({ name: "Synthetic View Client" }).expect(200);

    // Tenvo-only tools are out of reach until they exit.
    expect((await admin.get("/api/platform/tenants").expect(403)).body.error).toBe("VIEW_AS_OWNER_ACTIVE");
    await admin.put(`/api/platform/tenants/${tenant}/settings`).send({ tabs: [] }).expect(403);
  });

  it("returns the administrator's own access on exit", async () => {
    await admin.post("/api/staff/view-as/exit").expect(204);
    expect(await audit("tenant.view_as_owner_ended")).toBe(1);
    const me = (await admin.get("/api/staff/me").expect(200)).body;
    expect(me.staff.role).toBe("platform_admin");
    expect(me).not.toHaveProperty("viewingAs");
    expect(me.tenantId).toBe(tenant);
    await admin.get("/api/platform/tenants").expect(200);
    await owner.post("/api/staff/view-as/exit").expect(403);
  });

  it("ends when the administrator opens a workspace normally", async () => {
    await admin.post("/api/staff/switch-tenant").send({ tenantId: tenant, viewAs: "owner" }).expect(204);
    await admin.post("/api/staff/switch-tenant").send({ tenantId: tenant }).expect(204);
    expect((await admin.get("/api/staff/me").expect(200)).body.staff.role).toBe("platform_admin");
    await admin.patch("/api/admin/settings").send({ name: "Synthetic View Client Co" }).expect(200);
  });

  it("does not change what a real owner can do", async () => {
    expect((await owner.get("/api/staff/me").expect(200)).body).not.toHaveProperty("viewingAs");
    await owner.patch("/api/admin/settings").send({ name: "Synthetic View Client" }).expect(200);
  });
});
