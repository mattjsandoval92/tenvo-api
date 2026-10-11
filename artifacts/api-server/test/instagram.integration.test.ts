import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pool } from "@workspace/db";
import app from "../src/app";
import { decryptInstagramToken } from "../src/server/instagram-provider";

const origin = "https://tenvo.app";
const path = "/api/admin/socials/instagram";
const suffix = randomUUID();
const password = `synthetic-instagram-${suffix}`;
const slug = `instagram-${suffix}`;
let tenantId: string;
let otherTenantId: string;
let owner: ReturnType<typeof request.agent>;
let otherOwner: ReturnType<typeof request.agent>;
let staff: ReturnType<typeof request.agent>;
const ownerEmail = `instagram-owner-${suffix}@example.test`;
const shortToken = "synthetic-short-token-do-not-return";
const longToken = "synthetic-long-token-do-not-return";
const refreshedToken = "synthetic-refreshed-token-do-not-return";
const media = [
  { id: "901", media_type: "IMAGE", media_url: "https://cdn.example.test/901.jpg", permalink: "https://www.instagram.com/p/901/", caption: "Burger", timestamp: "2026-10-10T12:00:00Z" },
  { id: "902", media_type: "VIDEO", thumbnail_url: "https://cdn.example.test/902.jpg", permalink: "https://www.instagram.com/p/902/", timestamp: "2026-10-09T12:00:00Z" },
  { id: "903", media_type: "VIDEO", permalink: "https://www.instagram.com/p/903/" },
];
const mockProvider = () => vi.stubGlobal("fetch", vi.fn(async (url: URL | string) => {
  const parsed = new URL(String(url));
  const value = parsed.hostname === "api.instagram.com"
    ? { data: [{ access_token: shortToken, user_id: "101", permissions: "instagram_business_basic" }] }
    : parsed.pathname === "/access_token"
      ? { access_token: longToken, expires_in: 5184000 }
      : parsed.pathname === "/refresh_access_token"
        ? { access_token: refreshedToken, expires_in: 5184000 }
        : parsed.pathname.endsWith("/me")
          ? { user_id: "201", username: "synthetic.restaurant" }
          : { data: media };
  return new Response(JSON.stringify(value), { status: 200 });
}));
async function begin(agent = owner) {
  const response = await agent.post(`${path}/connect`).set("Origin", origin).send({}).expect(200);
  return new URL(response.body.authorizationUrl);
}
async function connect() {
  const url = await begin();
  return owner.get(`${path}/callback`).query({ state: url.searchParams.get("state"), code: "synthetic-once-code" }).expect(303);
}

describe.runIf(process.env.INSTAGRAM_TEST_DATABASE === "true")("Instagram Login tenant/session boundary and lifecycle", () => {
  beforeAll(async () => {
    vi.stubEnv("TENVO_INSTAGRAM_APP_ID", "28789592924017071");
    vi.stubEnv("TENVO_INSTAGRAM_APP_SECRET", "synthetic-meta-secret");
    vi.stubEnv("TENVO_INSTAGRAM_TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("hex"));
    vi.stubEnv("TENVO_INSTAGRAM_REDIRECT_URI", `${origin}${path}/callback`);
    vi.stubEnv("TENVO_INSTAGRAM_DASHBOARD_URL", `${origin}/admin/`);
    const tenants = await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Instagram test'),($2,'Other Instagram test') RETURNING id,slug", [slug, `${slug}-other`]);
    tenantId = tenants.rows.find((row) => row.slug === slug).id;
    otherTenantId = tenants.rows.find((row) => row.slug !== slug).id;
    const passwordHash = await bcrypt.hash(password, 10);
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      ($1,$3,'Owner','owner',$6),($1,$4,'Staff','staff',$6),($2,$5,'Other owner','owner',$6)`,
      [tenantId, otherTenantId, ownerEmail, `instagram-staff-${suffix}@example.test`, `instagram-other-${suffix}@example.test`, passwordHash]);
    owner = request.agent(app); otherOwner = request.agent(app); staff = request.agent(app);
    await owner.post("/api/staff/login").send({ email: ownerEmail, password }).expect(200);
    await otherOwner.post("/api/staff/login").send({ email: `instagram-other-${suffix}@example.test`, password }).expect(200);
    await staff.post("/api/staff/login").send({ email: `instagram-staff-${suffix}@example.test`, password }).expect(200);
  });
  beforeEach(async () => {
    await pool.query("DELETE FROM instagram_privacy_requests");
    await pool.query("DELETE FROM instagram_oauth_states WHERE tenant_id IN($1,$2)", [tenantId, otherTenantId]);
    await pool.query("DELETE FROM tenant_instagram_connections WHERE tenant_id IN($1,$2)", [tenantId, otherTenantId]);
    await pool.query("DELETE FROM tenant_social_settings WHERE tenant_id IN($1,$2)", [tenantId, otherTenantId]);
    mockProvider();
  });
  afterAll(async () => {
    await Promise.all([owner?.post("/api/staff/logout"), otherOwner?.post("/api/staff/logout"), staff?.post("/api/staff/logout")]);
    if (tenantId) await pool.query("DELETE FROM tenants WHERE id IN($1,$2)", [tenantId, otherTenantId]);
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  });

  it("requests only basic access with a random hashed state and returns to the fixed dashboard", async () => {
    const url = await begin();
    expect(url.origin).toBe("https://www.instagram.com");
    expect(url.searchParams.get("client_id")).toBe("28789592924017071");
    expect(url.searchParams.get("scope")).toBe("instagram_business_basic");
    expect(url.searchParams.get("redirect_uri")).toBe(`${origin}${path}/callback`);
    expect(url.searchParams.get("state")).toMatch(/^[\w-]{43}$/);
    const stored = (await pool.query("SELECT * FROM instagram_oauth_states WHERE tenant_id=$1", [tenantId])).rows[0];
    expect(stored.state_hash).toBe(createHash("sha256").update(url.searchParams.get("state")!).digest("hex"));
    expect(JSON.stringify(stored)).not.toContain(url.searchParams.get("state"));
    const response = await owner.get(`${path}/callback`).query({ code: "once", state: url.searchParams.get("state"), returnTo: "https://evil.example" }).expect(303);
    expect(response.headers.location).toBe(`${origin}/admin/?panel=socials&instagram=connected`);
    const status = await owner.get("/api/admin/socials").expect(200);
    expect(status.body.instagramAuthorization).toMatchObject({ status: "connected", username: "synthetic.restaurant" });
    expect(status.body.instagramMedia.map((p: any) => p.id)).toEqual(["ig_901", "ig_902"]);
    expect(status.body.settings.profiles).toContainEqual({ platform: "instagram", url: "https://www.instagram.com/synthetic.restaurant/" });
    expect(JSON.stringify(status.body)).not.toMatch(/synthetic-(short|long)-token|token_ciphertext|client_secret/);
    const row = (await pool.query("SELECT * FROM tenant_instagram_connections WHERE tenant_id=$1", [tenantId])).rows[0];
    expect(row.token_ciphertext).not.toContain(longToken);
    expect(decryptInstagramToken(row.token_ciphertext, tenantId, "201")).toBe(longToken);
    expect(() => decryptInstagramToken(row.token_ciphertext, otherTenantId, "201")).toThrow();
    await owner.get(`${path}/callback`).query({ code: "replay", state: url.searchParams.get("state") }).expect(400);
  });

  it("keeps provenance server-owned and prevents a stale owner draft from restoring deleted imports", async () => {
    await connect();
    const payload = (await owner.get("/api/admin/socials").expect(200)).body;
    const settings = { ...payload.settings, posts: [{ ...payload.instagramMedia[0], instagramSource: { appUserId: "wrong", authorizedAt: new Date().toISOString() } }], instagramHiddenPostIds: ["ig_902"] };
    const saved = await owner.put("/api/admin/socials").send(settings).expect(200);
    expect(saved.body.settings.posts[0].instagramSource.appUserId).toBe("101");
    expect(saved.body.settings.instagramHiddenSources.ig_902.appUserId).toBe("101");
    const encoded = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "101", issued_at: Math.floor(Date.now() / 1000) })).toString("base64url");
    const signature = createHmac("sha256", "synthetic-meta-secret").update(encoded).digest("base64url");
    await request(app).post("/api/integrations/instagram/data-deletion").type("form").send({ signed_request: `${signature}.${encoded}` }).expect(200);
    await owner.put("/api/admin/socials").send(settings).expect(409);
    const reloaded = await owner.get("/api/admin/socials").expect(200);
    expect(reloaded.body.settings.posts).toEqual([]);
    expect(reloaded.body.settings.instagramHiddenPostIds).toEqual([]);
    expect(reloaded.body.instagramMedia).toEqual([]);
  });

  it("rejects missing/expired/replayed states, wrong tenant and a different session for the same owner", async () => {
    const url = await begin(); const state = url.searchParams.get("state");
    await request(app).get(`${path}/callback`).query({ state, code: "once" }).expect(401);
    await otherOwner.get(`${path}/callback`).query({ state, code: "once" }).expect(400);
    const otherSession = request.agent(app);
    await otherSession.post("/api/staff/login").send({ email: ownerEmail, password }).expect(200);
    await otherSession.get(`${path}/callback`).query({ state, code: "once" }).expect(400);
    await otherSession.post("/api/staff/logout");
    await owner.get(`${path}/callback`).query({ code: "once" }).expect(400);
    await pool.query("UPDATE instagram_oauth_states SET expires_at=now()-interval '1 minute' WHERE tenant_id=$1", [tenantId]);
    await owner.get(`${path}/callback`).query({ state, code: "once" }).expect(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("enforces owner role/origin and ignores tenant supplied in headers or request bodies", async () => {
    await staff.post(`${path}/connect`).set("Origin", origin).send({}).expect(403);
    await staff.post(`${path}/disconnect`).set("Origin", origin).send({}).expect(403);
    await request(app).post(`${path}/connect`).set("Origin", origin).send({}).expect(401);
    await owner.post(`${path}/connect`).set("Origin", "https://evil.example").send({}).expect(403);
    await owner.post(`${path}/connect`).send({}).expect(403);
    await owner.post(`${path}/connect`).set("Origin", origin).set("X-Tenant-Id", otherTenantId).send({ tenantId: otherTenantId }).expect(200);
    expect((await pool.query("SELECT tenant_id FROM instagram_oauth_states")).rows.map((row) => row.tenant_id)).toEqual([tenantId]);
    const other = await otherOwner.get("/api/admin/socials").expect(200);
    expect(other.body.instagramAuthorization.status).toBe("needs_authorization");
  });

  it("handles denied consent and provider failure without returning credentials or an arbitrary redirect", async () => {
    const denied = await begin();
    const response = await owner.get(`${path}/callback`).query({ state: denied.searchParams.get("state"), error: "access_denied", error_description: longToken }).expect(303);
    expect(response.headers.location).toBe(`${origin}/admin/?panel=socials&instagram=denied`);
    expect(fetch).not.toHaveBeenCalled();
    const failed = await begin();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error(`private-provider-url?access_token=${longToken}`); }));
    const result = await owner.get(`${path}/callback`).query({ state: failed.searchParams.get("state"), code: "once" }).expect(303);
    expect(result.headers.location).toBe(`${origin}/admin/?panel=socials&instagram=failed`);
    expect(JSON.stringify(result.body)).not.toContain(longToken);
    expect((await owner.get("/api/admin/socials")).body.instagramAuthorization.status).toBe("disconnected");
  });

  it("keeps the public contract and supports latest hidden posts plus ordered selected/manual posts", async () => {
    await connect();
    const manual = { id: "manual", imageUrl: "https://cdn.example.test/manual.jpg", postUrl: "https://www.instagram.com/p/manual/", caption: "Manual", altText: "Manual image", visible: true };
    const imported = (await owner.get("/api/admin/socials")).body.instagramMedia[1];
    const settings = { showOnHome: true, showFollowButton: true, profiles: [], posts: [manual, imported], instagramFeedMode: "latest", instagramHiddenPostIds: ["ig_902"] };
    await owner.put("/api/admin/socials").send(settings).expect(200);
    let config = (await request(app).get(`/api/tenant/${slug}`).expect(200)).body;
    expect(Object.keys(config.socials).sort()).toEqual(["posts", "profiles", "show_follow_button", "show_on_home"]);
    expect(JSON.stringify(config.socials)).not.toMatch(/instagramSource|appUserId|authorizedAt/);
    expect(config.socials.posts.map((p: any) => p.id)).toEqual(["ig_901"]);
    expect(config.instagramAuthorization).toBeUndefined();
    await owner.put("/api/admin/socials").send({ ...settings, instagramFeedMode: "selected", posts: [imported, manual] }).expect(200);
    config = (await request(app).get(`/api/tenant/${slug}`).expect(200)).body;
    expect(config.socials.posts.map((p: any) => p.id)).toEqual(["ig_902", "manual"]);
  });

  it("syncs new tokens without premature refresh, extends older tokens, and handles expiration/revocation", async () => {
    await connect();
    vi.mocked(fetch).mockClear();
    await owner.post(`${path}/refresh`).set("Origin", origin).send({}).expect(200);
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url)).some((url) => url.includes("/refresh_access_token"))).toBe(false);
    await pool.query("UPDATE tenant_instagram_connections SET token_issued_at=now()-interval '25 hours' WHERE tenant_id=$1", [tenantId]);
    await owner.post(`${path}/refresh`).set("Origin", origin).send({}).expect(200);
    const refreshed = (await pool.query("SELECT * FROM tenant_instagram_connections WHERE tenant_id=$1", [tenantId])).rows[0];
    expect(decryptInstagramToken(refreshed.token_ciphertext, tenantId, "201")).toBe(refreshedToken);
    await pool.query("UPDATE tenant_instagram_connections SET expires_at=now()-interval '1 minute' WHERE tenant_id=$1", [tenantId]);
    expect((await owner.get("/api/admin/socials")).body.instagramAuthorization.status).toBe("expired");
    await owner.post(`${path}/refresh`).set("Origin", origin).send({}).expect(409);
    expect((await pool.query("SELECT token_ciphertext FROM tenant_instagram_connections WHERE tenant_id=$1", [tenantId])).rows[0].token_ciphertext).toBeNull();
    await connect();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: 190, message: longToken } }), { status: 400 })));
    const revoked = await owner.post(`${path}/refresh`).set("Origin", origin).send({}).expect(409);
    expect(JSON.stringify(revoked.body)).not.toContain(longToken);
    expect((await owner.get("/api/admin/socials")).body.instagramAuthorization.status).toBe("needs_authorization");
  });

  it("disconnect removes tokens/media and pending states without losing curated posts", async () => {
    await connect();
    const status = (await owner.get("/api/admin/socials")).body;
    await owner.put("/api/admin/socials").send({ ...status.settings, posts: [status.instagramMedia[0]], instagramFeedMode: "latest" }).expect(200);
    const pending = await begin();
    await owner.post(`${path}/disconnect`).set("Origin", origin).send({}).expect(200);
    const row = (await pool.query("SELECT * FROM tenant_instagram_connections WHERE tenant_id=$1", [tenantId])).rows[0];
    expect(row).toMatchObject({ status: "disconnected", token_ciphertext: null, media: [], instagram_user_id: null });
    const result = await owner.get("/api/admin/socials").expect(200);
    expect(result.body.settings.posts).toHaveLength(1);
    expect(result.body.instagramMedia).toEqual([]);
    expect((await request(app).get(`/api/tenant/${slug}`)).body.socials.posts).toEqual([]);
    await owner.get(`${path}/callback`).query({ state: pending.searchParams.get("state"), code: "once" }).expect(400);
    expect((await request(app).get(`/api/tenant/${slug}-other`)).body.socials.posts).toEqual([]);
  });

  it("does not claim connection when configuration is incomplete", async () => {
    const secret = process.env.TENVO_INSTAGRAM_APP_SECRET!;
    delete process.env.TENVO_INSTAGRAM_APP_SECRET;
    try {
      const response = await owner.get("/api/admin/socials").expect(200);
      expect(response.body.instagramAuthorization).toMatchObject({ status: "not_configured", canConnect: false });
      await owner.post(`${path}/connect`).set("Origin", origin).send({}).expect(503);
    } finally { process.env.TENVO_INSTAGRAM_APP_SECRET = secret; }
  });

  it("cannot resurrect a connection disconnected while its OAuth exchange is in flight", async () => {
    const url = await begin();
    const original = fetch;
    let release!: () => void;
    let started!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const exchanging = new Promise<void>((resolve) => { started = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (target: URL | string, init?: RequestInit) => {
      if (new URL(String(target)).hostname === "api.instagram.com") {
        started(); await blocked;
      }
      return original(target as any, init);
    }));
    const callback = owner.get(`${path}/callback`).query({ state: url.searchParams.get("state"), code: "once" }).then((response) => response);
    await exchanging;
    await owner.post(`${path}/disconnect`).set("Origin", origin).send({}).expect(200);
    release();
    const response = await callback;
    expect(response.headers.location).toBe(`${origin}/admin/?panel=socials&instagram=failed`);
    const row = (await pool.query("SELECT status,token_ciphertext,media FROM tenant_instagram_connections WHERE tenant_id=$1", [tenantId])).rows[0];
    expect(row).toEqual({ status: "disconnected", token_ciphertext: null, media: [] });
  });

  it("retains a successfully refreshed token when media sync has a transient failure", async () => {
    await connect();
    await pool.query("UPDATE tenant_instagram_connections SET token_issued_at=now()-interval '25 hours' WHERE tenant_id=$1", [tenantId]);
    const original = fetch;
    vi.stubGlobal("fetch", vi.fn(async (target: URL | string, init?: RequestInit) => {
      if (new URL(String(target)).pathname.endsWith("/media")) return new Response("{}", { status: 503 });
      return original(target as any, init);
    }));
    await owner.post(`${path}/refresh`).set("Origin", origin).send({}).expect(502);
    const row = (await pool.query("SELECT * FROM tenant_instagram_connections WHERE tenant_id=$1", [tenantId])).rows[0];
    expect(row.status).toBe("connected");
    expect(decryptInstagramToken(row.token_ciphertext, tenantId, "201")).toBe(refreshedToken);
    expect(Date.now() - row.token_issued_at.getTime()).toBeLessThan(10000);
    expect(row.media).toHaveLength(2);
  });
});
