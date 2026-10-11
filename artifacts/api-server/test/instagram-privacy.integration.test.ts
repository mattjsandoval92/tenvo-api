import { createHmac, randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pool } from "@workspace/db";
import app from "../src/app";
import { completeInstagramAuthorization } from "../src/server/instagram-connection";
import { instagramAccountHash } from "../src/server/instagram-privacy";

const path = "/api/integrations/instagram";
const secret = "synthetic-privacy-app-secret";
const origin = "https://tenvo.app";
let tenants: string[] = [];
function signed(payload: Record<string, unknown> = {}, key = secret) {
  const body = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "101", issued_at: Math.floor(Date.now() / 1000), ...payload })).toString("base64url");
  return `${createHmac("sha256", key).update(body).digest("base64url")}.${body}`;
}
const source = (appUserId: string) => ({ appUserId, authorizedAt: new Date(Date.now() - 60_000).toISOString() });
const post = (id: string, appUserId?: string) => ({
  id, imageUrl: `https://cdn.example.test/${id}.jpg`, postUrl: `https://www.instagram.com/p/${id}/`,
  caption: "Synthetic post", altText: "Synthetic image", visible: true, ...(appUserId ? { instagramSource: source(appUserId) } : {}),
});
async function seed() {
  // Two connections to the requesting account; one unrelated account whose
  // Graph ID equals that account's app-scoped ID. Never match Graph IDs.
  for (const [index, tenant] of tenants.entries()) {
    const target = index < 2;
    await pool.query(`INSERT INTO tenant_instagram_connections(tenant_id,instagram_user_id,instagram_app_user_id,
      username,token_ciphertext,expires_at,token_issued_at,authorized_at,status,media)
      VALUES($1,$2,$3,$4,'synthetic-ciphertext',now()+interval '1 day',now(),now()-interval '1 minute','connected',$5)`,
      [tenant, target ? "201" : "101", target ? "101" : "303", target ? "requesting.account" : "other.account",
        JSON.stringify([post("ig_901", target ? "101" : "303")])]);
    const linked = target ? "https://www.instagram.com/requesting.account/" : "https://www.instagram.com/other.account/";
    await pool.query("INSERT INTO tenant_social_settings(tenant_id,settings) VALUES($1,$2)", [tenant, JSON.stringify({
      showOnHome: true, showFollowButton: true, instagramFeedMode: "selected",
      profiles: [{ platform: "instagram", url: linked }, { platform: "facebook", url: "https://facebook.com/manual" }],
      instagramProfileSource: { ...source(target ? "101" : "303"), url: linked },
      posts: [post("manual"), post("ig_901", target ? "101" : "303"), post("ig_older", target ? "101" : "303"), post("ig_different", "404")],
      instagramHiddenPostIds: ["ig_older", "ig_different"],
      instagramHiddenSources: { ig_older: source(target ? "101" : "303"), ig_different: source("404") },
    })]);
    await pool.query(`INSERT INTO instagram_oauth_states(state_hash,tenant_id,owner_id,session_hash,generation,expires_at)
      VALUES($1,$2,$3,'synthetic',0,now()+interval '1 hour')`, [randomUUID(), tenant, randomUUID()]);
  }
}
async function snapshot() {
  return {
    connections: (await pool.query("SELECT * FROM tenant_instagram_connections WHERE tenant_id=ANY($1::uuid[]) ORDER BY tenant_id", [tenants])).rows,
    settings: (await pool.query("SELECT * FROM tenant_social_settings WHERE tenant_id=ANY($1::uuid[]) ORDER BY tenant_id", [tenants])).rows,
    states: (await pool.query("SELECT * FROM instagram_oauth_states WHERE tenant_id=ANY($1::uuid[]) ORDER BY tenant_id", [tenants])).rows,
  };
}
describe.runIf(process.env.INSTAGRAM_PRIVACY_TEST_DATABASE === "true")("Meta Instagram privacy authenticity and account isolation", () => {
  beforeAll(async () => {
    vi.stubEnv("TENVO_INSTAGRAM_APP_ID", "28789592924017071");
    vi.stubEnv("TENVO_INSTAGRAM_APP_SECRET", secret);
    vi.stubEnv("TENVO_INSTAGRAM_REDIRECT_URI", `${origin}/api/admin/socials/instagram/callback`);
    vi.stubEnv("TENVO_INSTAGRAM_DASHBOARD_URL", `${origin}/admin/`);
    vi.stubEnv("TENVO_INSTAGRAM_TOKEN_ENCRYPTION_KEY", "ab".repeat(32));
    const suffix = randomUUID();
    tenants = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic A'),($2,'Synthetic B'),($3,'Synthetic C') RETURNING id",
      [`privacy-a-${suffix}`, `privacy-b-${suffix}`, `privacy-c-${suffix}`])).rows.map((row) => row.id);
  });
  beforeEach(async () => {
    await pool.query("DELETE FROM instagram_oauth_states WHERE tenant_id=ANY($1::uuid[])", [tenants]);
    await pool.query("DELETE FROM tenant_instagram_connections WHERE tenant_id=ANY($1::uuid[])", [tenants]);
    await pool.query("DELETE FROM tenant_social_settings WHERE tenant_id=ANY($1::uuid[])", [tenants]);
    await pool.query("DELETE FROM instagram_privacy_requests");
    await seed();
  });
  afterAll(async () => {
    await pool.query("DELETE FROM tenants WHERE id=ANY($1::uuid[])", [tenants]);
    await pool.query("DELETE FROM instagram_privacy_requests");
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  });
  it("rejects invalid signatures, malformed envelopes, wrong algorithm/app, and invalid timestamps without writes", async () => {
    const before = await snapshot();
    const invalid = ["", "junk", "a.b.c", signed({}, "wrong-key"), signed({ algorithm: "none" }),
      signed({ user_id: "bad-id" }), signed({ user_id: 9007199254740993 }), signed({ issued_at: null }),
      signed({ issued_at: Math.floor(Date.now() / 1000) + 600 }), signed({ expires: 1 }), signed({ app_id: "2290280358396778" })];
    for (const value of invalid) {
      for (const route of ["deauthorize", "data-deletion"]) {
        await request(app).post(`${path}/${route}`).type("form").send({ signed_request: value }).expect(400);
      }
    }
    await request(app).post(`${path}/data-deletion`).type("form").send({ signed_request: ["a", "b"] }).expect(400);
    await request(app).post(`${path}/data-deletion`).type("form").send({ signed_request: "a".repeat(11_000) }).expect(413);
    await request(app).post(`${path}/data-deletion`).set("Content-Type", "application/json").send('{"broken"').expect(400);
    expect(await snapshot()).toEqual(before);
    expect((await pool.query("SELECT count(*)::int AS n FROM instagram_privacy_requests")).rows[0].n).toBe(0);
  });
  it("deletes only the requesting account across tenants, including older imports, and returns a private completed status", async () => {
    const before = await snapshot();
    const response = await request(app).post(`${path}/data-deletion`).set("Origin", "https://www.instagram.com")
      .type("form").send({ signed_request: signed() }).expect(200);
    expect(response.body.confirmation_code).toMatch(/^[a-f0-9]{32}$/);
    expect(response.body.url).toBe(`${origin}${path}/data-deletion/status/${response.body.confirmation_code}`);
    const after = await snapshot();
    for (const tenant of tenants.slice(0, 2)) {
      const row = after.connections.find((r) => r.tenant_id === tenant);
      expect(row).toMatchObject({ status: "disconnected", token_ciphertext: null, instagram_user_id: null,
        instagram_app_user_id: null, username: null, authorized_by: null, authorized_at: null, media: [], generation: 1 });
      const settings = after.settings.find((r) => r.tenant_id === tenant).settings;
      expect(settings.posts.map((p: { id: string }) => p.id)).toEqual(["manual", "ig_different"]);
      expect(settings.profiles).toEqual([{ platform: "facebook", url: "https://facebook.com/manual" }]);
      expect(settings.instagramHiddenPostIds).toEqual(["ig_different"]);
      expect(settings.instagramProfileSource).toBeUndefined();
      expect(after.states.some((r) => r.tenant_id === tenant)).toBe(false);
    }
    for (const part of ["connections", "settings", "states"] as const) {
      expect(after[part].filter((r) => r.tenant_id === tenants[2])).toEqual(before[part].filter((r) => r.tenant_id === tenants[2]));
    }
    const status = await request(app).get(new URL(response.body.url).pathname).expect(200);
    expect(status.text).toContain("Instagram data deletion completed");
    expect(status.text).not.toMatch(/requesting\.account|other\.account|synthetic-ciphertext/);
    expect(status.headers["cache-control"]).toBe("no-store");
    expect(status.headers["referrer-policy"]).toBe("no-referrer");
    expect(status.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    await request(app).get(`${path}/data-deletion/status/${"0".repeat(32)}`).expect(404);
    const receipts = (await pool.query("SELECT * FROM instagram_privacy_requests")).rows;
    expect(JSON.stringify(receipts)).not.toContain(secret);
    expect(receipts[0].account_hash).toMatch(/^[a-f0-9]{64}$/);
  });
  it("handles concurrent identical repeats once, returns the same receipt, and never re-erases newer consent", async () => {
    const envelope = signed();
    const responses = await Promise.all(Array.from({ length: 3 }, () => request(app).post(`${path}/data-deletion`).type("form").send({ signed_request: envelope }).expect(200)));
    expect(new Set(responses.map((response) => response.body.confirmation_code)).size).toBe(1);
    expect((await pool.query("SELECT count(*)::int AS n FROM instagram_privacy_requests")).rows[0].n).toBe(1);
    await pool.query("UPDATE tenant_instagram_connections SET instagram_app_user_id='101',authorized_at=now()+interval '2 seconds',status='connected',token_ciphertext='new-consent' WHERE tenant_id=$1", [tenants[0]]);
    const before = await snapshot();
    await request(app).post(`${path}/data-deletion`).type("form").send({ signed_request: envelope }).expect(200);
    expect(await snapshot()).toEqual(before);
  });
  it("deauthorizes without cookies or encryption key; unknown accounts are harmless", async () => {
    vi.stubEnv("TENVO_INSTAGRAM_TOKEN_ENCRYPTION_KEY", "");
    const before = await snapshot();
    await request(app).post(`${path}/deauthorize`).type("form").send({ signed_request: signed({ user_id: "999" }) }).expect(200, { success: true });
    expect(await snapshot()).toEqual(before);
    await request(app).post(`${path}/deauthorize`).type("form").send({ signed_request: signed() }).expect(200, { success: true });
    expect((await snapshot()).connections.filter((r) => r.status === "disconnected")).toHaveLength(2);
    vi.stubEnv("TENVO_INSTAGRAM_APP_SECRET", "");
    await request(app).post(`${path}/deauthorize`).type("form").send({ signed_request: signed() }).expect(503);
    vi.stubEnv("TENVO_INSTAGRAM_APP_SECRET", secret);
    vi.stubEnv("TENVO_INSTAGRAM_TOKEN_ENCRYPTION_KEY", "ab".repeat(32));
  });
  it("removes historical imports after switching accounts without unlinking the current different account", async () => {
    await pool.query("UPDATE tenant_instagram_connections SET instagram_app_user_id='505',instagram_user_id='606',username='new.account' WHERE tenant_id=$1", [tenants[0]]);
    const before = await snapshot();
    await request(app).post(`${path}/data-deletion`).type("form").send({ signed_request: signed() }).expect(200);
    const after = await snapshot();
    expect(after.connections.find((r) => r.tenant_id === tenants[0])).toEqual(before.connections.find((r) => r.tenant_id === tenants[0]));
    expect(after.settings.find((r) => r.tenant_id === tenants[0]).settings.posts.map((p: { id: string }) => p.id)).toEqual(["manual", "ig_different"]);
    expect(after.states.find((r) => r.tenant_id === tenants[0])).toEqual(before.states.find((r) => r.tenant_id === tenants[0]));
  });
  it("blocks an in-flight first authorization from resurrecting erased account data", async () => {
    const startedAt = new Date(Date.now() - 60_000);
    await request(app).post(`${path}/data-deletion`).type("form").send({ signed_request: signed() }).expect(200);
    vi.stubGlobal("fetch", vi.fn(async (url: URL | string) => {
      const parsed = new URL(String(url));
      const value = parsed.hostname === "api.instagram.com" ? { data: [{ access_token: "synthetic", user_id: "101", permissions: "instagram_business_basic" }] }
        : parsed.pathname === "/access_token" ? { access_token: "synthetic-long", expires_in: 5184000 }
          : parsed.pathname.endsWith("/me") ? { user_id: "201", username: "requesting.account" } : { data: [] };
      return new Response(JSON.stringify(value));
    }));
    await expect(completeInstagramAuthorization(tenants[0]!, randomUUID(), 1, "synthetic-code", startedAt)).rejects.toMatchObject({ reason: "conflict" });
    expect((await pool.query("SELECT token_ciphertext FROM tenant_instagram_connections WHERE tenant_id=$1", [tenants[0]])).rows[0].token_ciphertext).toBeNull();
    expect(instagramAccountHash("101")).toMatch(/^[a-f0-9]{64}$/);
    vi.unstubAllGlobals();
  });
  it("does not erase data from newer consent when an older signed event arrives late", async () => {
    const future = new Date(Date.now() + 10_000).toISOString();
    await pool.query("UPDATE tenant_instagram_connections SET authorized_at=$2 WHERE tenant_id=$1", [tenants[0], future]);
    const settings = (await pool.query("SELECT settings FROM tenant_social_settings WHERE tenant_id=$1", [tenants[0]])).rows[0].settings;
    for (const p of settings.posts) if (p.instagramSource?.appUserId === "101") p.instagramSource.authorizedAt = future;
    settings.instagramProfileSource.authorizedAt = future;
    settings.instagramHiddenSources.ig_older.authorizedAt = future;
    await pool.query("UPDATE tenant_social_settings SET settings=$2 WHERE tenant_id=$1", [tenants[0], JSON.stringify(settings)]);
    const before = await snapshot();
    await request(app).post(`${path}/data-deletion`).type("form").send({ signed_request: signed() }).expect(200);
    const after = await snapshot();
    for (const part of ["connections", "settings", "states"] as const) {
      expect(after[part].filter((r) => r.tenant_id === tenants[0])).toEqual(before[part].filter((r) => r.tenant_id === tenants[0]));
    }
  });
  it("rolls back every deletion if persisting its receipt fails", async () => {
    const before = await snapshot();
    await pool.query(`CREATE FUNCTION instagram_privacy_fixture_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic receipt failure'; END $$;
      CREATE TRIGGER instagram_privacy_fixture_fail BEFORE INSERT ON instagram_privacy_requests
      FOR EACH ROW EXECUTE FUNCTION instagram_privacy_fixture_fail();`);
    try {
      await request(app).post(`${path}/data-deletion`).type("form").send({ signed_request: signed() }).expect(503);
      expect(await snapshot()).toEqual(before);
      expect((await pool.query("SELECT count(*)::int AS n FROM instagram_privacy_requests")).rows[0].n).toBe(0);
    } finally {
      await pool.query("DROP TRIGGER instagram_privacy_fixture_fail ON instagram_privacy_requests; DROP FUNCTION instagram_privacy_fixture_fail();");
    }
  });
});
