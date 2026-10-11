import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { pool, type PoolClient } from "@workspace/db";
import type { TenantSocialSettings } from "@workspace/db/schema";
import { INSTAGRAM_CALLBACK_PATH } from "./instagram-provider";

export class InstagramPrivacyError extends Error {
  constructor(public reason: "configuration" | "invalid_request") { super(reason); }
}

export function instagramPrivacyConfig() {
  const appId = process.env.TENVO_INSTAGRAM_APP_ID;
  const secret = process.env.TENVO_INSTAGRAM_APP_SECRET;
  try {
    const callback = new URL(process.env.TENVO_INSTAGRAM_REDIRECT_URI ?? "");
    if (!appId || !/^\d+$/.test(appId) || !secret || callback.protocol !== "https:" ||
        callback.pathname !== INSTAGRAM_CALLBACK_PATH || callback.username || callback.password || callback.search || callback.hash) {
      throw new Error("configuration");
    }
    // Cleanup must remain available even when the separate encryption key is missing.
    return { appId, secret, origin: callback.origin };
  } catch { throw new InstagramPrivacyError("configuration"); }
}

export function instagramAccountHash(appUserId: string) {
  const config = instagramPrivacyConfig();
  return createHmac("sha256", config.secret).update(`instagram:${config.appId}:${appUserId}`).digest("hex");
}

export async function lockInstagramAccount(client: PoolClient, accountHash: string) {
  await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [BigInt.asIntN(64, BigInt(`0x${accountHash.slice(0, 16)}`)).toString(10)]);
}

export function verifyInstagramSignedRequest(value: unknown) {
  const config = instagramPrivacyConfig();
  const fail = () => { throw new InstagramPrivacyError("invalid_request"); };
  if (typeof value !== "string" || value.length > 8192) return fail();
  const parts = value.split(".");
  if (parts.length !== 2 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return fail();
  const [signature, encoded] = parts as [string, string];
  const supplied = Buffer.from(signature, "base64url");
  const expected = createHmac("sha256", config.secret).update(encoded).digest();
  if (supplied.length !== expected.length || supplied.toString("base64url") !== signature ||
      !timingSafeEqual(supplied, expected)) return fail();
  let payload: Record<string, unknown>;
  try {
    const decoded = Buffer.from(encoded, "base64url");
    if (decoded.toString("base64url") !== encoded) return fail();
    payload = JSON.parse(decoded.toString("utf8"));
  } catch { return fail(); }
  if (!payload || Array.isArray(payload) || payload.algorithm !== "HMAC-SHA256" ||
      typeof payload.user_id !== "string" || !/^\d{1,30}$/.test(payload.user_id) ||
      !Number.isSafeInteger(payload.issued_at) || Number(payload.issued_at) <= 0 ||
      Number(payload.issued_at) > Math.floor(Date.now() / 1000) + 300) return fail();
  if (payload.expires !== undefined && (!Number.isSafeInteger(payload.expires) ||
      Number(payload.expires) < 0 || (Number(payload.expires) > 0 && Number(payload.expires) < Date.now() / 1000))) return fail();
  if (payload.app_id !== undefined && String(payload.app_id) !== config.appId) return fail();
  return { appUserId: payload.user_id, issuedAt: new Date(Number(payload.issued_at) * 1000), signedRequest: value };
}

export async function processInstagramPrivacyRequest(kind: "deauthorize" | "data_deletion", signedRequest: unknown) {
  const verified = verifyInstagramSignedRequest(signedRequest);
  const accountHash = instagramAccountHash(verified.appUserId);
  const requestHash = createHash("sha256").update(`${kind}:${verified.signedRequest}`).digest("hex");
  // Meta uses whole seconds; allow the remainder of that same second.
  const cutoff = new Date(verified.issuedAt.getTime() + 999);
  const belongs = (source?: { appUserId: string; authorizedAt: string }) =>
    source?.appUserId === verified.appUserId && Number.isFinite(Date.parse(source.authorizedAt)) &&
    Date.parse(source.authorizedAt) <= cutoff.getTime();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockInstagramAccount(client, accountHash);
    const repeated = (await client.query("SELECT confirmation_code FROM instagram_privacy_requests WHERE request_hash=$1", [requestHash])).rows[0];
    if (repeated) { await client.query("COMMIT"); return repeated.confirmation_code as string; }
    const connections = await client.query(
      `SELECT tenant_id,media FROM tenant_instagram_connections WHERE instagram_app_user_id=$1
       AND (authorized_at IS NULL OR authorized_at <= $2) ORDER BY tenant_id FOR UPDATE`,
      [verified.appUserId, cutoff]);
    const activeTenants = connections.rows.map((row) => row.tenant_id as string);
    const settingsRows = await client.query(
      `SELECT tenant_id,settings FROM tenant_social_settings WHERE tenant_id=ANY($2::uuid[])
       OR settings->'posts' @> $3::jsonb
       OR settings->'instagramProfileSource'->>'appUserId'=$1
       OR EXISTS(SELECT 1 FROM jsonb_each(COALESCE(settings->'instagramHiddenSources','{}')) h WHERE h.value->>'appUserId'=$1)
       ORDER BY tenant_id FOR UPDATE`,
      [verified.appUserId, activeTenants, JSON.stringify([{ instagramSource: { appUserId: verified.appUserId } }])]);
    const changed = new Set(activeTenants);
    for (const row of settingsRows.rows) {
      const settings = row.settings as TenantSocialSettings;
      const before = JSON.stringify(settings);
      const removed = new Set(settings.posts.filter((post) => belongs(post.instagramSource)).map((post) => post.id));
      const cache = connections.rows.find((connection) => connection.tenant_id === row.tenant_id);
      for (const post of cache?.media ?? []) removed.add(post.id);
      settings.posts = settings.posts.filter((post) => !belongs(post.instagramSource));
      if (belongs(settings.instagramProfileSource)) {
        const profileUrl = settings.instagramProfileSource!.url;
        settings.profiles = settings.profiles.filter((profile) => profile.platform !== "instagram" || profile.url !== profileUrl);
        delete settings.instagramProfileSource;
      }
      for (const [id, source] of Object.entries(settings.instagramHiddenSources ?? {})) {
        if (belongs(source)) { removed.add(id); delete settings.instagramHiddenSources![id]; }
      }
      settings.instagramHiddenPostIds = (settings.instagramHiddenPostIds ?? []).filter((id) => !removed.has(id));
      if (before !== JSON.stringify(settings)) {
        await client.query("UPDATE tenant_social_settings SET settings=$2,updated_at=now() WHERE tenant_id=$1", [row.tenant_id, JSON.stringify(settings)]);
        changed.add(row.tenant_id);
      }
    }
    if (activeTenants.length) {
      await client.query(`UPDATE tenant_instagram_connections SET instagram_app_user_id=NULL,instagram_user_id=NULL,
        username=NULL,authorized_by=NULL,authorized_at=NULL,token_ciphertext=NULL,expires_at=NULL,token_issued_at=NULL,
        media='[]',last_synced_at=NULL,status='disconnected',generation=generation+1,updated_at=now()
        WHERE tenant_id=ANY($1::uuid[])`, [activeTenants]);
      await client.query("DELETE FROM instagram_oauth_states WHERE tenant_id=ANY($1::uuid[])", [activeTenants]);
    }
    if (changed.size) await client.query("UPDATE tenants SET config_version=config_version+1,updated_at=now() WHERE id=ANY($1::uuid[])", [[...changed]]);
    const code = randomBytes(16).toString("hex");
    // Minimal receipt: no raw account ID, payload, username, or token.
    await client.query(`INSERT INTO instagram_privacy_requests(request_hash,account_hash,kind,confirmation_code,issued_at)
      VALUES($1,$2,$3,$4,$5)`, [requestHash, accountHash, kind, code, verified.issuedAt]);
    await client.query("COMMIT");
    return code;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
