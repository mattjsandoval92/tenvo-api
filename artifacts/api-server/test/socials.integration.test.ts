import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import app from "../src/app";
import { ensureSocialSettings } from "../src/server/social-settings";

const suffix = randomUUID();
const password = `socials-${suffix}`;
const slugA = `socials-a-${suffix}`;
const slugB = `socials-b-${suffix}`;
const ownerEmail = `socials-owner-${suffix}@example.test`;
const staffEmail = `socials-staff-${suffix}@example.test`;
const ownerBEmail = `socials-owner-b-${suffix}@example.test`;
let tenantA = "";
let tenantB = "";
let ownerAgent: ReturnType<typeof request.agent>;
let ownerBAgent: ReturnType<typeof request.agent>;
let staffAgent: ReturnType<typeof request.agent>;

const rows = <T>(result: { rows: unknown[] }) => result.rows as T[];

describe.runIf(process.env.SOCIALS_TEST_DATABASE === "true")("tenant socials dashboard and public content contract", () => {
  beforeAll(async () => {
    await ensureSocialSettings();
    const tenantRows = await db.execute(sql`
      INSERT INTO tenants (slug, name)
      VALUES (${slugA}, 'Socials tenant A'), (${slugB}, 'Socials tenant B')
      RETURNING id, slug
    `);
    tenantA = rows<{ id: string; slug: string }>(tenantRows).find((row) => row.slug === slugA)!.id;
    tenantB = rows<{ id: string; slug: string }>(tenantRows).find((row) => row.slug === slugB)!.id;

    const passwordHash = await bcrypt.hash(password, 10);
    await db.execute(sql`
      INSERT INTO staff_users (tenant_id, email, password_hash, name, role, active)
      VALUES
        (${tenantA}, ${ownerEmail}, ${passwordHash}, 'Socials owner A', 'owner', true),
        (${tenantA}, ${staffEmail}, ${passwordHash}, 'Socials staff A', 'staff', true),
        (${tenantB}, ${ownerBEmail}, ${passwordHash}, 'Socials owner B', 'owner', true)
    `);
    ownerAgent = request.agent(app);
    ownerBAgent = request.agent(app);
    staffAgent = request.agent(app);
    await ownerAgent.post("/api/staff/login").send({ email: ownerEmail, password }).expect(200);
    await ownerBAgent.post("/api/staff/login").send({ email: ownerBEmail, password }).expect(200);
    await staffAgent.post("/api/staff/login").send({ email: staffEmail, password }).expect(200);
  });

  afterAll(async () => {
    await Promise.all([
      ownerAgent?.post("/api/staff/logout"),
      ownerBAgent?.post("/api/staff/logout"),
      staffAgent?.post("/api/staff/logout"),
    ]);
    if (tenantA) await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantA}`);
    if (tenantB) await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantB}`);
  });

  it("persists owner edits and returns visible ordered posts from the public tenant endpoint", async () => {
    const empty = await ownerAgent.get("/api/admin/socials").expect(200);
    expect(empty.body.settings).toEqual({
      showOnHome: false,
      showFollowButton: true,
      profiles: [],
      posts: [],
    });
    expect(empty.body.instagramAuthorization.status).toBe("not_configured");
    expect(empty.body.instagramAuthorization.requiredSetup).toEqual(expect.arrayContaining([
      expect.stringContaining("Meta app"),
      expect.stringContaining("Replit Secrets"),
      expect.stringContaining("owner authorization"),
    ]));

    const first = {
      id: "post-first",
      imageUrl: "https://cdn.example.test/first.jpg",
      postUrl: "https://www.instagram.com/p/first/",
      caption: "First caption",
      altText: "First image",
      visible: true,
    };
    const hidden = {
      id: "post-hidden",
      imageUrl: "https://cdn.example.test/hidden.jpg",
      postUrl: "https://www.instagram.com/p/hidden/",
      caption: "Hidden caption",
      altText: "Hidden image",
      visible: false,
    };
    const saved = {
      showOnHome: true,
      showFollowButton: true,
      profiles: [{ platform: "instagram", url: "https://www.instagram.com/socials.test/" }],
      posts: [first, hidden],
    };
    await ownerAgent.put("/api/admin/socials").send(saved).expect(200);

    let publicConfig = await request(app).get(`/api/tenant/${slugA}`).expect(200);
    expect(publicConfig.body.socials).toEqual({
      show_on_home: true,
      show_follow_button: true,
      profiles: saved.profiles,
      posts: [first],
    });

    const reordered = { ...saved, showOnHome: false, showFollowButton: false, posts: [hidden, first] };
    await ownerAgent.put("/api/admin/socials").send(reordered).expect(200);
    const reloaded = await ownerAgent.get("/api/admin/socials").expect(200);
    expect(reloaded.body.settings).toEqual(reordered);
    publicConfig = await request(app).get(`/api/tenant/${slugA}`).expect(200);
    expect(publicConfig.body.socials).toEqual({
      show_on_home: false,
      show_follow_button: false,
      profiles: saved.profiles,
      posts: [first],
    });

    const emptySaved = {
      showOnHome: false,
      showFollowButton: true,
      profiles: [],
      posts: [],
    };
    await ownerAgent.put("/api/admin/socials").send(emptySaved).expect(200);
    publicConfig = await request(app).get(`/api/tenant/${slugA}`).expect(200);
    expect(publicConfig.body.socials).toEqual({
      show_on_home: false,
      show_follow_button: true,
      profiles: [],
      posts: [],
    });
  });

  it("rejects non-HTTPS links and limits socials to the authenticated tenant owner", async () => {
    const invalid = {
      showOnHome: true,
      showFollowButton: true,
      profiles: [{ platform: "instagram", url: "http://instagram.com/nope" }],
      posts: [],
    };
    await ownerAgent.put("/api/admin/socials").send(invalid).expect(400);
    await ownerAgent.get("/api/admin/socials").expect(200).then((response) => {
      expect(response.body.settings.profiles).toEqual([]);
    });

    await staffAgent.get("/api/admin/socials").expect(403);
    await staffAgent.put("/api/admin/socials").send(invalid).expect(403);
    await request(app).get("/api/admin/socials").expect(401);

    const tenantBSettings = await ownerBAgent.get("/api/admin/socials").expect(200);
    expect(tenantBSettings.body.settings.profiles).toEqual([]);
    expect(tenantBSettings.body.settings.posts).toEqual([]);
    const publicB = await request(app).get(`/api/tenant/${slugB}`).expect(200);
    expect(publicB.body.socials.profiles).toEqual([]);
    expect(publicB.body.socials.posts).toEqual([]);
  });
});
