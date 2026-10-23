import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { CuratedSocialPost } from "@workspace/db/schema";

export const INSTAGRAM_SCOPE = "instagram_business_basic";
export const INSTAGRAM_CALLBACK_PATH = "/api/admin/socials/instagram/callback";

export function instagramConfig() {
  const appId = process.env.TENVO_INSTAGRAM_APP_ID;
  const appSecret = process.env.TENVO_INSTAGRAM_APP_SECRET;
  const key = process.env.TENVO_INSTAGRAM_TOKEN_ENCRYPTION_KEY;
  const redirectUri = process.env.TENVO_INSTAGRAM_REDIRECT_URI;
  const dashboardUrl = process.env.TENVO_INSTAGRAM_DASHBOARD_URL;
  try {
    if (!appId || !/^\d+$/.test(appId) || !appSecret || !key || !/^[a-fA-F0-9]{64}$/.test(key)) return undefined;
    if (!redirectUri || !dashboardUrl) return undefined;
    const callback = new URL(redirectUri);
    const dashboard = new URL(dashboardUrl);
    if (callback.protocol !== "https:" || callback.pathname !== INSTAGRAM_CALLBACK_PATH ||
        callback.search || callback.hash || callback.username || callback.password ||
        dashboard.origin !== callback.origin || dashboard.username || dashboard.password ||
        !["/admin/", "/tenvo-dashboard/"].includes(dashboard.pathname) || dashboard.search || dashboard.hash) return undefined;
    return { appId, appSecret, key: Buffer.from(key, "hex"), redirectUri, dashboardUrl };
  } catch {
    return undefined;
  }
}

export class InstagramError extends Error {
  constructor(public reason: "configuration" | "authorization" | "provider" | "invalid_state" | "expired_state" | "conflict" | "refresh_too_early") {
    super(reason);
  }
}

export function encryptInstagramToken(token: string, tenantId: string, accountId: string): string {
  const config = instagramConfig();
  if (!config) throw new InstagramError("configuration");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", config.key, iv);
  cipher.setAAD(Buffer.from(`${tenantId}:${accountId}`));
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptInstagramToken(value: string, tenantId: string, accountId: string): string {
  const config = instagramConfig();
  if (!config) throw new InstagramError("configuration");
  try {
    const [version, iv, tag, payload] = value.split(".");
    if (version !== "v1" || !iv || !tag || !payload) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", config.key, Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(`${tenantId}:${accountId}`));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(payload, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new InstagramError("authorization");
  }
}

// Never propagate provider responses, fetch exceptions or request URLs: those can contain tokens.
async function providerJson(url: URL, init: RequestInit = {}): Promise<any> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15000), redirect: "error" });
    // Preserve exact integer account IDs before JSON.parse can round them.
    const data: any = JSON.parse((await response.text()).replace(/("user_id"\s*:\s*)((?:0|[1-9]\d*))(?=\s*[,}])/g, '$1"$2"'));
    if (!response.ok || data.error || data.error_type) {
      console.warn("Instagram provider request rejected", { endpoint: url.pathname, status: response.status, code: typeof data.error?.code === "number" ? data.error.code : null });
      if ([190, 102].includes(data.error?.code) || response.status === 401 || response.status === 403) {
        throw new InstagramError("authorization");
      }
      throw new InstagramError("provider");
    }
    return data;
  } catch (error) {
    if (error instanceof InstagramError) throw error;
    throw new InstagramError("provider");
  }
}

function graphUrl(path: string, token: string) {
  const url = new URL(path, "https://graph.instagram.com");
  url.searchParams.set("access_token", token);
  return url;
}

export async function exchangeInstagramCode(code: string) {
  const config = instagramConfig();
  if (!config) throw new InstagramError("configuration");
  const form = new FormData();
  Object.entries({ client_id: config.appId, client_secret: config.appSecret, grant_type: "authorization_code", redirect_uri: config.redirectUri, code }).forEach(([k, v]) => form.set(k, v));
  const shortResponse = await providerJson(new URL("https://api.instagram.com/oauth/access_token"), { method: "POST", body: form });
  const short = shortResponse.data?.[0] ?? shortResponse;
  const permissions = (Array.isArray(short.permissions) ? short.permissions : String(short.permissions ?? "").split(",")).map((permission: unknown) => String(permission).trim());
  // Meta can return an integer ID in the flat token response. Reject unsafe
  // integers rather than silently rounding an account identifier.
  const appUserId = typeof short.user_id === "string" ? short.user_id :
    typeof short.user_id === "number" && Number.isSafeInteger(short.user_id) && short.user_id > 0 ? String(short.user_id) : "";
  if (typeof short.access_token !== "string" || !short.access_token || !/^\d{1,30}$/.test(appUserId) || !permissions.includes(INSTAGRAM_SCOPE)) {
    console.warn("Instagram token response rejected", { stage: "short_token", userIdType: typeof short.user_id, validUserId: /^\d{1,30}$/.test(appUserId), hasToken: typeof short.access_token === "string" && !!short.access_token, hasBasicPermission: permissions.includes(INSTAGRAM_SCOPE) });
    throw new InstagramError("authorization");
  }
  const url = graphUrl("/access_token", short.access_token);
  url.searchParams.set("grant_type", "ig_exchange_token");
  url.searchParams.set("client_secret", config.appSecret);
  const long = await providerJson(url);
  if (!long.access_token || !(Number(long.expires_in) > 0)) throw new InstagramError("provider");
  const profileUrl = graphUrl("/v25.0/me", long.access_token);
  profileUrl.searchParams.set("fields", "user_id,username");
  const profileResponse = await providerJson(profileUrl);
  const profile = profileResponse.data?.[0] ?? profileResponse;
  if (!profile.user_id || !profile.username || !/^\d+$/.test(String(profile.user_id)) ||
      !/^[A-Za-z0-9._]{1,30}$/.test(profile.username)) throw new InstagramError("provider");
  return { token: String(long.access_token), accountId: String(profile.user_id), appUserId, username: String(profile.username), expiresIn: Number(long.expires_in) };
}

export async function refreshInstagramToken(token: string) {
  const url = graphUrl("/refresh_access_token", token);
  url.searchParams.set("grant_type", "ig_refresh_token");
  const data = await providerJson(url);
  if (!data.access_token || !(Number(data.expires_in) > 0)) throw new InstagramError("provider");
  return { token: String(data.access_token), expiresIn: Number(data.expires_in) };
}

function safeHttps(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; } catch { return false; }
}

export async function fetchInstagramMedia(accountId: string, token: string, source?: CuratedSocialPost["instagramSource"]): Promise<CuratedSocialPost[]> {
  if (!/^\d+$/.test(accountId)) throw new InstagramError("provider");
  const url = graphUrl(`/v25.0/${accountId}/media`, token);
  url.searchParams.set("fields", "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,children{media_type,media_url,thumbnail_url}");
  url.searchParams.set("limit", "30");
  const response = await providerJson(url);
  if (!Array.isArray(response.data)) throw new InstagramError("provider");
  return response.data.slice(0, 30).sort((a: any, b: any) =>
    (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0)).flatMap((media: any) => {
    const child = media.children?.data?.[0];
    const imageUrl = media.media_type === "VIDEO" ? media.thumbnail_url :
      media.media_type === "CAROUSEL_ALBUM" ? (child?.media_type === "VIDEO" ? child.thumbnail_url : child?.media_url) ?? media.media_url : media.media_url;
    if (!/^\d+$/.test(String(media.id)) || !safeHttps(imageUrl) || !safeHttps(media.permalink)) return [];
    const caption = String(media.caption ?? "").slice(0, 500);
    return [{ id: `ig_${media.id}`, imageUrl, postUrl: media.permalink, caption, altText: caption.slice(0, 300) || "Instagram post", visible: true, ...(source ? { instagramSource: source } : {}) }];
  });
}
