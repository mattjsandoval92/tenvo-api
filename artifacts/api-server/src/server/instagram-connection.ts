import { createHash, randomBytes } from "node:crypto";
import { pool } from "@workspace/db";
import type { CuratedSocialPost, TenantSocialSettings } from "@workspace/db/schema";
import { logger } from "../lib/logger";
import { defaultSocialSettings } from "./social-settings";
import { lockInstagramAccount, instagramAccountHash } from "./instagram-privacy";
import { decryptInstagramToken, encryptInstagramToken, exchangeInstagramCode, fetchInstagramMedia, instagramConfig, InstagramError, INSTAGRAM_SCOPE, refreshInstagramToken } from "./instagram-provider";

type Connection = {
  tenant_id: string;
  instagram_user_id: string | null;
  instagram_app_user_id: string | null;
  authorized_at: Date | null;
  username: string | null;
  token_ciphertext: string | null;
  expires_at: Date | null;
  token_issued_at: Date | null;
  status: string;
  generation: number;
  media: CuratedSocialPost[];
  last_synced_at: Date | null;
};
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const setup = [
  "Configure Instagram Login in Meta app 2290280358396778. Use Instagram application ID 28789592924017071 and its Instagram App Secret, not a Facebook Login secret.",
  "Set TENVO_INSTAGRAM_APP_ID, TENVO_INSTAGRAM_REDIRECT_URI, and TENVO_INSTAGRAM_DASHBOARD_URL as configuration; set TENVO_INSTAGRAM_APP_SECRET and TENVO_INSTAGRAM_TOKEN_ENCRYPTION_KEY in Replit Secrets. The encryption key must be 64 hexadecimal characters (32 random bytes).",
  "Register the exact callback shown here in Instagram Business login settings. Request only instagram_business_basic.",
  "Complete owner authorization with a Business or Creator Instagram account. Standard Access is limited to accounts you own/manage and add to the app; other merchants require Advanced Access and Meta App Review.",
];

async function connection(tenantId: string): Promise<Connection | undefined> {
  return (await pool.query<Connection>("SELECT * FROM tenant_instagram_connections WHERE tenant_id=$1", [tenantId])).rows[0];
}

export async function instagramAdminState(tenantId: string) {
  const config = instagramConfig();
  const row = await connection(tenantId);
  let status = row?.status ?? "needs_authorization";
  if (!config) status = "not_configured";
  else if (status === "connected" && (!row?.expires_at || row.expires_at.getTime() <= Date.now())) status = "expired";
  const messages: Record<string, string> = {
    not_configured: "Instagram Login configuration is incomplete. Curated posts remain usable without OAuth.",
    needs_authorization: "Owner authorization is required. Connect a professional Instagram account to import its profile and media.",
    connected: "Connected with basic profile/media access only. Latest posts are cached and synchronized periodically; Refresh also updates them now.",
    expired: "The Instagram token expired. Reconnect to authorize again; expired tokens cannot be refreshed.",
    disconnected: "Disconnected from Tenvo. Manual content remains; Meta privacy requests remove imported Instagram data. To also revoke Meta permissions after local unlinking, remove Tappass in Instagram Apps and websites.",
  };
  return {
    instagramAuthorization: {
      status,
      message: messages[status] ?? messages.needs_authorization,
      requiredSetup: setup,
      canConnect: Boolean(config),
      callbackUrl: config?.redirectUri ?? process.env.TENVO_INSTAGRAM_REDIRECT_URI ?? null,
      username: row?.username ?? null,
      expiresAt: row?.expires_at?.toISOString() ?? null,
      lastSyncedAt: row?.last_synced_at?.toISOString() ?? null,
    },
    instagramMedia: status === "connected" ? row?.media ?? [] : [],
  };
}

export async function beginInstagramAuthorization(tenantId: string, ownerId: string, sessionId: string) {
  const config = instagramConfig();
  if (!config) throw new InstagramError("configuration");
  const state = randomBytes(32).toString("base64url");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO tenant_instagram_connections(tenant_id) VALUES($1) ON CONFLICT DO NOTHING", [tenantId]);
    const row = (await client.query("SELECT generation FROM tenant_instagram_connections WHERE tenant_id=$1 FOR UPDATE", [tenantId])).rows[0];
    await client.query("DELETE FROM instagram_oauth_states WHERE tenant_id=$1 OR expires_at < now()", [tenantId]);
    await client.query("INSERT INTO instagram_oauth_states(state_hash,tenant_id,owner_id,session_hash,generation,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes')",
      [hash(state), tenantId, ownerId, hash(sessionId), row.generation]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
  const url = new URL("https://www.instagram.com/oauth/authorize");
  Object.entries({ client_id: config.appId, redirect_uri: config.redirectUri, response_type: "code", scope: INSTAGRAM_SCOPE, state, enable_fb_login: "false", force_reauth: "true" }).forEach(([k, v]) => url.searchParams.set(k, v));
  return url.toString();
}

export async function consumeInstagramState(state: string, tenantId: string, ownerId: string, sessionId: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(state)) throw new InstagramError("invalid_state");
  const params = [hash(state), tenantId, ownerId, hash(sessionId)];
  const result = await pool.query(
    `UPDATE instagram_oauth_states SET consumed_at=now()
     WHERE state_hash=$1 AND tenant_id=$2 AND owner_id=$3 AND session_hash=$4
       AND consumed_at IS NULL AND expires_at > now() RETURNING generation,created_at`, params);
  if (!result.rows[0]) {
    const row = (await pool.query("SELECT expires_at,consumed_at FROM instagram_oauth_states WHERE state_hash=$1 AND tenant_id=$2 AND owner_id=$3 AND session_hash=$4", params)).rows[0];
    throw new InstagramError(row && !row.consumed_at && row.expires_at.getTime() <= Date.now() ? "expired_state" : "invalid_state");
  }
  return { generation: Number(result.rows[0].generation), startedAt: result.rows[0].created_at as Date };
}

export async function completeInstagramAuthorization(tenantId: string, ownerId: string, generation: number, code: string, startedAt: Date) {
  const account = await exchangeInstagramCode(code);
  const authorizedAt = new Date();
  const source = { appUserId: account.appUserId, authorizedAt: authorizedAt.toISOString() };
  const media = await fetchInstagramMedia(account.accountId, account.token, source);
  const ciphertext = encryptInstagramToken(account.token, tenantId, account.accountId);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const accountHash = instagramAccountHash(account.appUserId);
    await lockInstagramAccount(client, accountHash);
    // An already-started authorization must not resurrect data erased by Meta,
    // including a first connection whose account was unknown when cleanup began.
    const erased = await client.query("SELECT 1 FROM instagram_privacy_requests WHERE account_hash=$1 AND completed_at >= $2 LIMIT 1", [accountHash, startedAt]);
    if (erased.rowCount) throw new InstagramError("conflict");
    const result = await client.query(
      `UPDATE tenant_instagram_connections SET instagram_user_id=$2,username=$3,authorized_by=$4,
       token_ciphertext=$5,expires_at=$6,token_issued_at=now(),status='connected',media=$7,
       last_synced_at=now(),updated_at=now(),generation=generation+1,instagram_app_user_id=$9,authorized_at=$10
       WHERE tenant_id=$1 AND generation=$8 RETURNING tenant_id`,
      [tenantId, account.accountId, account.username, ownerId, ciphertext, new Date(Date.now() + account.expiresIn * 1000), JSON.stringify(media), generation, account.appUserId, authorizedAt]);
    if (!result.rowCount) throw new InstagramError("conflict");
    const saved = (await client.query("SELECT settings FROM tenant_social_settings WHERE tenant_id=$1 FOR UPDATE", [tenantId])).rows[0];
    const settings: TenantSocialSettings = saved?.settings ?? defaultSocialSettings;
    const connectedSettings = { ...settings, instagramProfileSource: { ...source, url: `https://www.instagram.com/${account.username}/` }, profiles: [
      ...settings.profiles.filter((profile) => profile.platform !== "instagram"),
      { platform: "instagram", url: `https://www.instagram.com/${account.username}/` },
    ] };
    await client.query(`INSERT INTO tenant_social_settings(tenant_id,settings) VALUES($1,$2)
      ON CONFLICT(tenant_id) DO UPDATE SET settings=EXCLUDED.settings,updated_at=now()`,
      [tenantId, JSON.stringify(connectedSettings)]);
    await client.query("UPDATE tenants SET config_version=config_version+1,updated_at=now() WHERE id=$1", [tenantId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK"); throw error;
  } finally { client.release(); }
}

export async function disconnectInstagram(tenantId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`UPDATE tenant_instagram_connections SET token_ciphertext=NULL,instagram_user_id=NULL,
      username=NULL,authorized_by=NULL,expires_at=NULL,token_issued_at=NULL,media='[]',last_synced_at=NULL,
      status='disconnected',generation=generation+1,updated_at=now() WHERE tenant_id=$1`, [tenantId]);
    await client.query("DELETE FROM instagram_oauth_states WHERE tenant_id=$1", [tenantId]);
    await client.query("UPDATE tenants SET config_version=config_version+1,updated_at=now() WHERE id=$1", [tenantId]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

export async function synchronizeInstagram(tenantId: string) {
  const row = await connection(tenantId);
  if (!row || row.status !== "connected" || !row.token_ciphertext || !row.instagram_user_id || !row.expires_at) throw new InstagramError("authorization");
  try {
    if (row.expires_at.getTime() <= Date.now()) throw new InstagramError("authorization");
    let token = decryptInstagramToken(row.token_ciphertext, tenantId, row.instagram_user_id);
    let expiresAt = row.expires_at;
    let issuedAt = row.token_issued_at ?? new Date();
    // Meta permits refresh only after 24 hours. A newer token can still sync media.
    if (Date.now() - issuedAt.getTime() >= 24 * 60 * 60 * 1000) {
      const refreshed = await refreshInstagramToken(token);
      token = refreshed.token;
      expiresAt = new Date(Date.now() + refreshed.expiresIn * 1000);
      issuedAt = new Date();
      // A successful refresh must survive a later media failure. Compare the old ciphertext
      // so another instance cannot overwrite a concurrent refresh or authorization.
      const refreshedCiphertext = encryptInstagramToken(token, tenantId, row.instagram_user_id);
      const refreshedRow = await pool.query(`UPDATE tenant_instagram_connections SET token_ciphertext=$2,
        expires_at=$3,token_issued_at=$4,updated_at=now() WHERE tenant_id=$1 AND generation=$5
        AND token_ciphertext=$6 AND status='connected' RETURNING tenant_id`,
        [tenantId, refreshedCiphertext, expiresAt, issuedAt, row.generation, row.token_ciphertext]);
      if (!refreshedRow.rowCount) throw new InstagramError("conflict");
      row.token_ciphertext = refreshedCiphertext;
    }
    const source = row.instagram_app_user_id && row.authorized_at
      ? { appUserId: row.instagram_app_user_id, authorizedAt: row.authorized_at.toISOString() } : undefined;
    const media = await fetchInstagramMedia(row.instagram_user_id, token, source);
    const ciphertext = encryptInstagramToken(token, tenantId, row.instagram_user_id);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE tenant_instagram_connections SET token_ciphertext=$2,expires_at=$3,token_issued_at=$4,
         media=$5,last_synced_at=now(),updated_at=now() WHERE tenant_id=$1 AND generation=$6
         AND token_ciphertext=$7 AND status='connected' RETURNING tenant_id`,
        [tenantId, ciphertext, expiresAt, issuedAt, JSON.stringify(media), row.generation, row.token_ciphertext]);
      if (!updated.rowCount) throw new InstagramError("conflict");
      const saved = (await client.query("SELECT settings FROM tenant_social_settings WHERE tenant_id=$1 FOR UPDATE", [tenantId])).rows[0];
      if (saved) {
        const settings = saved.settings as TenantSocialSettings;
        const fresh = new Map(media.map((post) => [post.id, post]));
        settings.posts = settings.posts.map((post) => {
          const current = fresh.get(post.id);
          return current ? { ...post, imageUrl: current.imageUrl, postUrl: current.postUrl } : post;
        });
        await client.query("UPDATE tenant_social_settings SET settings=$2,updated_at=now() WHERE tenant_id=$1", [tenantId, JSON.stringify(settings)]);
      }
      await client.query("UPDATE tenants SET config_version=config_version+1,updated_at=now() WHERE id=$1", [tenantId]);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
  } catch (error) {
    if (error instanceof InstagramError && error.reason === "authorization") {
      const updated = await pool.query(`UPDATE tenant_instagram_connections SET status=$4,token_ciphertext=NULL,media='[]',
        generation=generation+1,updated_at=now() WHERE tenant_id=$1 AND generation=$2 AND token_ciphertext=$3 RETURNING tenant_id`,
        [tenantId, row.generation, row.token_ciphertext, row.expires_at.getTime() <= Date.now() ? "expired" : "needs_authorization"]);
      if (updated.rowCount) await pool.query("UPDATE tenants SET config_version=config_version+1 WHERE id=$1", [tenantId]);
    }
    throw error;
  }
}

export async function publicSocialPosts(tenantId: string, settings: TenantSocialSettings) {
  // Account provenance is owner-only. Keep the native post contract explicit.
  const publicPost = (post: CuratedSocialPost) => ({
    id: post.id, imageUrl: post.imageUrl, postUrl: post.postUrl,
    caption: post.caption, altText: post.altText, visible: post.visible,
  });
  if (settings.instagramFeedMode !== "latest") return settings.posts.filter((post) => post.visible).map(publicPost);
  const row = await connection(tenantId);
  if (!row || row.status !== "connected" || !row.expires_at || row.expires_at.getTime() <= Date.now()) return [];
  const hidden = new Set(settings.instagramHiddenPostIds ?? []);
  return row.media.filter((post) => !hidden.has(post.id)).map(publicPost);
}

let syncing = false;
export async function synchronizeInstagramConnections() {
  if (syncing || !instagramConfig()) return;
  syncing = true;
  try {
    const rows = await pool.query("SELECT tenant_id FROM tenant_instagram_connections WHERE status='connected' AND (last_synced_at IS NULL OR last_synced_at < now()-interval '6 hours' OR expires_at < now()+interval '7 days')");
    for (const row of rows.rows) {
      try { await synchronizeInstagram(row.tenant_id); }
      catch (error) { logger.warn({ operation: "instagram_sync", tenantId: row.tenant_id, reason: error instanceof InstagramError ? error.reason : "storage" }, "Instagram sync did not complete"); }
    }
  } catch { logger.error({ operation: "instagram_sync" }, "Instagram sync scheduler failed"); }
  finally { syncing = false; }
}
