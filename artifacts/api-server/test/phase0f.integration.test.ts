import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import sharp from "sharp";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import app from "../src/app";

const suffix = randomUUID();
const slug = `brand-gate-${suffix}`;
const password = `brand-gate-${suffix}`;
let tenantId = "";
let agent: ReturnType<typeof request.agent>;

const passingTheme = {
  colors: {
    primary: "#1D4ED8",
    secondary: "#0F766E",
    background: "#FFFFFF",
    surface: "#F8FAFC",
    text: "#0F172A",
    mutedText: "#475569",
    onPrimary: "#FFFFFF",
  },
  fonts: { display: "Switzer", body: "Inter" },
  radius: "md",
  cardRadius: "lg",
  assets: {},
};

describe("Phase 0f brand manager gate", () => {
  beforeAll(async () => {
    const passwordHash = await bcrypt.hash(password, 10);
    const tenant = await db.execute(sql`
      INSERT INTO tenants (slug, name, brand_tokens, draft_tokens)
      VALUES (${slug}, 'Brand Gate', ${JSON.stringify(passingTheme)}::jsonb, ${JSON.stringify(passingTheme)}::jsonb)
      RETURNING id
    `);
    tenantId = (tenant.rows[0] as { id: string }).id;
    // App design is set by Tenvo: a platform administrator edits it inside the business's workspace.
    await db.execute(sql`
      INSERT INTO staff_users (tenant_id, email, password_hash, name, role, active)
      VALUES (${tenantId}, ${`owner-${suffix}@example.test`}, ${passwordHash}, 'Brand owner', 'owner', true),
             (NULL, ${`admin-${suffix}@example.test`}, ${passwordHash}, 'Brand admin', 'platform_admin', true)
    `);
    const owner = request.agent(app);
    await owner.post("/api/staff/login").send({ email: `owner-${suffix}@example.test`, password }).expect(200);
    await owner.patch("/api/admin/tenant/preview").send(passingTheme).expect(403);
    await owner.post("/api/admin/tenant/publish").send({}).expect(403);
    agent = request.agent(app);
    await agent.post("/api/staff/login").send({
      email: `admin-${suffix}@example.test`,
      password,
    }).expect(200);
    await agent.post("/api/staff/switch-tenant").send({ tenantId }).expect(204);
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
  });

  it("stores a sanitized SVG with executable content removed", async () => {
    const malicious = Buffer.from(`
      <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" onload="alert('event')">
        <script>alert("script")</script>
        <foreignObject><iframe src="https://evil.example"></iframe></foreignObject>
        <a href="javascript:alert('link')"><rect width="64" height="64" fill="#1D4ED8"/></a>
      </svg>
    `);
    const upload = await agent.post("/api/admin/assets")
      .attach("logoMark", malicious, { filename: "not-trusted.txt", contentType: "text/plain" });
    if (upload.status !== 201) console.log({ svgUploadFailure: upload.body });
    expect(upload.status).toBe(201);
    const stored = await request(app).get(upload.body.url).expect(200);
    const storedText = stored.text ?? (Buffer.isBuffer(stored.body) ? stored.body.toString("utf8") : "");
    console.log({ storedSanitizedSvg: storedText });
    expect(storedText).toContain("<svg");
    expect(storedText).not.toMatch(/<script|onload|foreignObject|javascript:|evil\.example/i);
  }, 30_000);

  it("blocks low contrast, audits an owner override, and invalidates the public ETag", async () => {
    const before = await request(app).get(`/api/tenant/${slug}`).expect(200);
    const oldVersion = before.body.config_version as number;
    const oldEtag = before.headers.etag;
    const preview = await agent.get("/api/admin/tenant/preview").expect(200);
    const failingTheme = {
      ...preview.body.draft,
      colors: {
        ...preview.body.draft.colors,
        background: "#FFFFFF",
        surface: "#FFFFFF",
        text: "#FFFFFF",
        mutedText: "#FDFDFD",
      },
    };
    await agent.patch("/api/admin/tenant/preview").send(failingTheme).expect(200);
    const blocked = await agent.post("/api/admin/tenant/publish").send({}).expect(422);
    console.log("contrastPublishBlocked:", JSON.stringify(blocked.body, null, 2));
    expect(blocked.body.error).toBe("BRAND_CONTRAST_FAILED");
    expect(blocked.body.failures.length).toBeGreaterThan(0);

    const reason = "Approved campaign art exception for a time-limited launch.";
    const published = await agent.post("/api/admin/tenant/publish").send({
      overrideContrast: true,
      overrideReason: reason,
    }).expect(200);
    expect(published.body.configVersion).toBe(oldVersion + 1);

    const audit = await db.execute(sql`
      SELECT action, reason, details
      FROM admin_audit_logs
      WHERE tenant_id = ${tenantId}
        AND action = 'brand.publish_contrast_override'
      ORDER BY created_at DESC LIMIT 1
    `);
    console.log("contrastOverrideAudit:", JSON.stringify(audit.rows[0], null, 2));
    expect(audit.rows[0]).toMatchObject({ reason });

    const after = await request(app)
      .get(`/api/tenant/${slug}`)
      .set("If-None-Match", oldEtag)
      .expect(200);
    console.log({
      brandPublishVersion: { before: oldVersion, after: after.body.config_version },
      etagInvalidated: { before: oldEtag, after: after.headers.etag },
    });
    expect(after.body.config_version).toBe(oldVersion + 1);
    expect(after.headers.etag).not.toBe(oldEtag);
  }, 30_000);

  it("generates an iOS, Android, and splash ZIP from an exact 1024 PNG", async () => {
    const source = await sharp({
      create: { width: 1024, height: 1024, channels: 4, background: "#1D4ED8" },
    }).png().toBuffer();
    const response = await agent.post("/api/admin/assets/app-icon")
      .attach("appIcon", source, { filename: "app-icon.png", contentType: "application/octet-stream" })
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const bytes = response.body as Buffer;
    console.log({ appIconZip: { contentType: response.headers["content-type"], bytes: bytes.length } });
    expect(response.headers["content-type"]).toContain("application/zip");
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    expect(bytes.length).toBeGreaterThan(10_000);
  }, 30_000);
});