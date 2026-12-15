// Shopify store connection for any business: the owner connects their store with Shopify OAuth,
// Tenvo keeps an encrypted expiring offline token (plus its refresh token), and reads orders and
// products to show store KPIs. Shopify no longer accepts non-expiring tokens for the Admin API.
// Nothing is written to the store. Scopes: read_orders (last 60 days), read_products.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { pool } from "@workspace/db";
import { absoluteUrl } from "../config/base-urls";

export const SHOPIFY_SCOPES = "read_orders,read_products";
const SHOP_RE = /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/;

export class ShopifyError extends Error {
  constructor(public reason: "configuration" | "invalid_shop" | "invalid_state" | "expired_state" | "invalid_hmac" | "provider" | "not_connected" | "scope" | "shop_not_found") { super(reason); }
}

export type ShopifyConfig = { clientId: string; clientSecret: string; key: Buffer; apiVersion: string; redirectUri: string };
export function shopifyConfig(): ShopifyConfig | undefined {
  const clientId = process.env.SHOPIFY_CLIENT_ID?.trim(), clientSecret = process.env.SHOPIFY_CLIENT_SECRET?.trim(), key = process.env.SHOPIFY_TOKEN_KEY?.trim();
  if (!clientId || !clientSecret || !key || !/^[0-9a-f]{64}$/i.test(key)) return undefined;
  return { clientId, clientSecret, key: Buffer.from(key, "hex"), apiVersion: process.env.SHOPIFY_API_VERSION?.trim() || "2026-10", redirectUri: absoluteUrl("api", "/api/admin/shopify/callback") };
}

/** Accepts "store", "store.myshopify.com" or a full admin URL, and returns the permanent myshopify domain. */
export function normalizeShop(input: unknown): string {
  if (typeof input !== "string") throw new ShopifyError("invalid_shop");
  let v = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const admin = /^admin\.shopify\.com$/.test(v) ? input.trim().toLowerCase().match(/\/store\/([a-z0-9-]+)/)?.[1] : undefined;
  if (admin) v = `${admin}.myshopify.com`;
  if (!v.includes(".")) v = `${v}.myshopify.com`;
  if (!SHOP_RE.test(v)) throw new ShopifyError("invalid_shop");
  return v;
}

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
function encrypt(token: string, tenantId: string, shop: string, c: ShopifyConfig) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", c.key, iv);
  cipher.setAAD(Buffer.from(`${tenantId}:${shop}`));
  const data = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}
function decrypt(value: string, tenantId: string, shop: string, c: ShopifyConfig) {
  const [v, iv, tag, data] = value.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new ShopifyError("not_connected");
  const d = createDecipheriv("aes-256-gcm", c.key, Buffer.from(iv, "base64url"));
  d.setAAD(Buffer.from(`${tenantId}:${shop}`)); d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
}

// Tests swap the network for a fake Shopify.
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
let fetcher: Fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
export function setShopifyFetchForTests(f?: Fetch) { fetcher = f ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15000) })); }
type Lookup = (host: string) => Promise<string[]>;
const realLookup: Lookup = async (host) => (await lookup(host, { all: true })).map((a) => a.address);
let resolver: Lookup = realLookup;
export function setShopifyLookupForTests(f?: Lookup) { resolver = f ?? realLookup; }

const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const isPrivate = (ip: string) => isIP(ip) === 4
  ? /^(0|10|127)\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^192\.168\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)
  : /^(::1?$|f[cd]|fe[89ab]|::ffff:)/i.test(ip);
const probe = (url: string) => fetcher(url, { method: "GET", redirect: "manual", headers: { "user-agent": "Tenvo store connection" } });

/**
 * Turns whatever the owner typed into the store's permanent myshopify domain and checks the store exists.
 * Owners usually know their own web address (wewantcoldbeer.com), not the myshopify handle Shopify gave
 * them (v2cup1-nn.myshopify.com), so a custom domain is followed through its /admin redirect.
 */
export async function resolveShop(input: unknown): Promise<string> {
  if (typeof input !== "string") throw new ShopifyError("invalid_shop");
  const host = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  let shop: string;
  if (!host.includes(".") || host.endsWith(".myshopify.com") || host === "admin.shopify.com") shop = normalizeShop(input);
  else {
    if (!HOST_RE.test(host)) throw new ShopifyError("invalid_shop");
    // Only follow public web addresses: never let this request reach a private network.
    const addresses = await resolver(host).catch(() => [] as string[]);
    if (!addresses.length) throw new ShopifyError("shop_not_found");
    if (addresses.some(isPrivate)) throw new ShopifyError("invalid_shop");
    const res = await probe(`https://${host}/admin`).catch(() => undefined);
    const location = res?.headers.get("location") ?? "";
    const handle = location.match(/^https:\/\/([a-z0-9][a-z0-9-]{0,60})\.myshopify\.com(?:\/|$)/i)?.[1]
      ?? location.match(/^https:\/\/admin\.shopify\.com\/store\/([a-z0-9-]+)/i)?.[1];
    if (!handle) throw new ShopifyError("shop_not_found");
    shop = normalizeShop(handle);
  }
  // A handle that isn't a store gets Shopify's "store unavailable" page (404). Catch it here instead.
  const res = await probe(`https://${shop}/`).catch(() => undefined);
  if (res?.status === 404) throw new ShopifyError("shop_not_found");
  return shop;
}

export async function ensureShopify() {
  await pool.query(`CREATE TABLE IF NOT EXISTS tenant_shopify_connections(
    tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    shop text, token_ciphertext text, scopes text, status text NOT NULL DEFAULT 'disconnected',
    generation integer NOT NULL DEFAULT 0, shop_name text, currency text,
    connected_at timestamptz, disconnected_at timestamptz, last_error text, updated_at timestamptz NOT NULL DEFAULT now());
  ALTER TABLE tenant_shopify_connections ADD COLUMN IF NOT EXISTS refresh_ciphertext text,
    ADD COLUMN IF NOT EXISTS token_expires_at timestamptz, ADD COLUMN IF NOT EXISTS refresh_expires_at timestamptz;
  CREATE TABLE IF NOT EXISTS shopify_oauth_states(
    state_hash text PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    owner_id uuid NOT NULL, session_hash text NOT NULL, shop text NOT NULL, generation integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, consumed_at timestamptz);
  CREATE UNIQUE INDEX IF NOT EXISTS tenant_shopify_connections_shop ON tenant_shopify_connections(shop) WHERE status='connected';`);
}

export async function shopifyStatus(tenantId: string) {
  const row = (await pool.query("SELECT shop,status,shop_name,currency,connected_at,last_error FROM tenant_shopify_connections WHERE tenant_id=$1", [tenantId])).rows[0];
  return {
    available: !!shopifyConfig(),
    status: (row?.status ?? "disconnected") as "connected" | "disconnected" | "revoked" | "error",
    shop: row?.status === "connected" ? row.shop : null,
    shopName: row?.status === "connected" ? row.shop_name : null,
    currency: row?.currency ?? null,
    connectedAt: row?.connected_at ?? null,
    lastError: row?.status === "error" ? row.last_error : null,
  };
}

export async function beginShopifyAuthorization(tenantId: string, ownerId: string, sessionId: string, shopInput: unknown) {
  const c = shopifyConfig(); if (!c) throw new ShopifyError("configuration");
  const shop = await resolveShop(shopInput);
  const state = randomBytes(32).toString("base64url");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO tenant_shopify_connections(tenant_id) VALUES($1) ON CONFLICT DO NOTHING", [tenantId]);
    const row = (await client.query("SELECT generation FROM tenant_shopify_connections WHERE tenant_id=$1 FOR UPDATE", [tenantId])).rows[0];
    await client.query("DELETE FROM shopify_oauth_states WHERE tenant_id=$1 OR expires_at < now()", [tenantId]);
    await client.query("INSERT INTO shopify_oauth_states(state_hash,tenant_id,owner_id,session_hash,shop,generation,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '10 minutes')",
      [sha(state), tenantId, ownerId, sha(sessionId), shop, row.generation]);
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
  const url = new URL(`https://${shop}/admin/oauth/authorize`);
  url.searchParams.set("client_id", c.clientId); url.searchParams.set("scope", SHOPIFY_SCOPES);
  url.searchParams.set("redirect_uri", c.redirectUri); url.searchParams.set("state", state);
  return url.toString();
}

/** Shopify signs every OAuth redirect: HMAC-SHA256 (hex) of the other query params, sorted. */
export function verifyShopifyQuery(query: Record<string, unknown>, secret: string) {
  const hmac = typeof query.hmac === "string" ? query.hmac : "";
  const message = Object.keys(query).filter((k) => k !== "hmac" && k !== "signature").sort()
    .map((k) => `${k}=${Array.isArray(query[k]) ? (query[k] as string[]).join(",") : String(query[k])}`).join("&");
  const expected = Buffer.from(createHmac("sha256", secret).update(message).digest("hex"));
  const actual = Buffer.from(hmac);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
/** Webhooks: HMAC-SHA256 (base64) of the raw body. */
export function verifyShopifyWebhook(body: Buffer, signature: string, secret: string) {
  const expected = createHmac("sha256", secret).update(body).digest(), actual = Buffer.from(signature || "", "base64");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function completeShopifyAuthorization(tenantId: string, ownerId: string, sessionId: string, query: Record<string, unknown>) {
  const c = shopifyConfig(); if (!c) throw new ShopifyError("configuration");
  if (!verifyShopifyQuery(query, c.clientSecret)) throw new ShopifyError("invalid_hmac");
  const state = typeof query.state === "string" ? query.state : "", code = typeof query.code === "string" ? query.code : "";
  const shop = normalizeShop(query.shop);
  if (!/^[A-Za-z0-9_-]{43}$/.test(state) || !code) throw new ShopifyError("invalid_state");
  const used = (await pool.query(
    `UPDATE shopify_oauth_states SET consumed_at=now() WHERE state_hash=$1 AND tenant_id=$2 AND owner_id=$3 AND session_hash=$4 AND shop=$5
     AND consumed_at IS NULL AND expires_at > now() RETURNING generation`, [sha(state), tenantId, ownerId, sha(sessionId), shop])).rows[0];
  if (!used) throw new ShopifyError("invalid_state");
  const token = await tokenRequest(shop, { client_id: c.clientId, client_secret: c.clientSecret, code, expiring: "1" })
    .catch((e) => { throw e instanceof ShopifyError && e.reason === "not_connected" ? new ShopifyError("provider") : e; });
  const granted = new Set((token.scope ?? "").split(",").map((s) => s.trim()));
  if (!SHOPIFY_SCOPES.split(",").every((s) => granted.has(s) || (s.startsWith("read_") && granted.has(s.replace("read_", "write_"))))) throw new ShopifyError("scope");
  const shopInfo = await graphql(shop, token.access_token, c, `{ shop { name currencyCode } }`).catch(() => null);
  await pool.query(`UPDATE tenant_shopify_connections SET shop=$2, token_ciphertext=$3, refresh_ciphertext=$4, token_expires_at=$5, refresh_expires_at=$6,
      scopes=$7, status='connected', shop_name=$8, currency=$9,
      connected_at=now(), disconnected_at=NULL, last_error=NULL, generation=generation+1, updated_at=now() WHERE tenant_id=$1 AND generation=$10`,
    [tenantId, shop, ...grantColumns(token, tenantId, shop, c), token.scope ?? "", shopInfo?.shop?.name ?? shop, shopInfo?.shop?.currencyCode ?? null, used.generation]);
  // Shopify tells us when the app is removed, so the connection never shows as live when it isn't.
  await graphql(shop, token.access_token, c, `mutation($uri: URL!) { webhookSubscriptionCreate(topic: APP_UNINSTALLED, webhookSubscription: { uri: $uri, format: JSON }) { userErrors { message } } }`,
    { uri: absoluteUrl("api", "/api/shopify/webhooks") }).catch(() => undefined);
  kpiCache.delete(tenantId); catalogCache.delete(tenantId);
  return shop;
}

export async function disconnectShopify(tenantId: string, reason: "disconnected" | "revoked" = "disconnected") {
  await pool.query(`UPDATE tenant_shopify_connections SET status=$2, token_ciphertext=NULL, refresh_ciphertext=NULL, token_expires_at=NULL, refresh_expires_at=NULL,
    disconnected_at=now(), generation=generation+1, updated_at=now() WHERE tenant_id=$1`, [tenantId, reason]);
  kpiCache.delete(tenantId); catalogCache.delete(tenantId);
}

/** app/uninstalled and the mandatory privacy webhooks. Tenvo keeps no Shopify customer data. */
export async function handleShopifyWebhook(topic: string, shopHeader: string, body: Buffer, signature: string) {
  const c = shopifyConfig(); if (!c) throw new ShopifyError("configuration");
  if (!verifyShopifyWebhook(body, signature, c.clientSecret)) throw new ShopifyError("invalid_hmac");
  const shop = normalizeShop(shopHeader);
  if (topic === "app/uninstalled" || topic === "shop/redact") {
    const rows = (await pool.query("SELECT tenant_id FROM tenant_shopify_connections WHERE shop=$1", [shop])).rows;
    for (const r of rows) await disconnectShopify(r.tenant_id, "revoked");
  }
  // customers/data_request and customers/redact: nothing to return or delete, Tenvo stores no Shopify customers.
  return { received: true };
}

type TokenGrant = { access_token: string; scope?: string; expires_in?: number; refresh_token?: string; refresh_token_expires_in?: number };
/** POST /admin/oauth/access_token (form-encoded). A refused grant (400/401) means the store must connect again. */
async function tokenRequest(shop: string, params: Record<string, string>): Promise<TokenGrant> {
  const res = await fetcher(`https://${shop}/admin/oauth/access_token`, { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(params).toString() });
  if (res.status === 400 || res.status === 401) throw new ShopifyError("not_connected");
  if (!res.ok) throw new ShopifyError("provider");
  const t = await res.json().catch(() => ({})) as Partial<TokenGrant>;
  if (!t.access_token) throw new ShopifyError("provider");
  return t as TokenGrant;
}
const inSeconds = (s?: number) => (typeof s === "number" && s > 0 ? new Date(Date.now() + s * 1000) : null);
function grantColumns(t: TokenGrant, tenantId: string, shop: string, c: ShopifyConfig) {
  return [encrypt(t.access_token, tenantId, shop, c), t.refresh_token ? encrypt(t.refresh_token, tenantId, shop, c) : null,
    inSeconds(t.expires_in), inSeconds(t.refresh_token_expires_in)] as const;
}
const OFFLINE = "urn:shopify:params:oauth:token-type:offline-access-token";
const fresh = (expiresAt: unknown) => expiresAt != null && new Date(expiresAt as string).getTime() - Date.now() > 5 * 60 * 1000;

type ConnectionRow = { shop: string; token_ciphertext: string; status: string; shop_name: string | null; currency: string | null };
/**
 * A working Admin API token for the business's store. Access tokens last an hour: near expiry Tenvo
 * spends the refresh token (which rotates), and a token saved before expiring tokens is swapped once
 * through token exchange. The row lock keeps two servers from spending the same refresh token.
 */
async function storeAccess(tenantId: string, c: ShopifyConfig): Promise<{ row: ConnectionRow; token: string }> {
  const cols = "shop,token_ciphertext,refresh_ciphertext,token_expires_at,status,shop_name,currency";
  const row = (await pool.query(`SELECT ${cols} FROM tenant_shopify_connections WHERE tenant_id=$1`, [tenantId])).rows[0];
  // 'error' still holds a token: a refresh or swap may bring it back.
  if (!row || !["connected", "error"].includes(row.status) || !row.token_ciphertext) throw new ShopifyError("not_connected");
  if (fresh(row.token_expires_at)) return { row, token: decrypt(row.token_ciphertext, tenantId, row.shop, c) };
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = (await client.query(`SELECT ${cols} FROM tenant_shopify_connections WHERE tenant_id=$1 FOR UPDATE`, [tenantId])).rows[0];
    if (!r || !["connected", "error"].includes(r.status) || !r.token_ciphertext) throw new ShopifyError("not_connected");
    if (fresh(r.token_expires_at)) { await client.query("COMMIT"); return { row: r, token: decrypt(r.token_ciphertext, tenantId, r.shop, c) }; }
    const grant = await tokenRequest(r.shop, r.refresh_ciphertext
      ? { client_id: c.clientId, client_secret: c.clientSecret, grant_type: "refresh_token", refresh_token: decrypt(r.refresh_ciphertext, tenantId, r.shop, c) }
      : { client_id: c.clientId, client_secret: c.clientSecret, grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
          subject_token: decrypt(r.token_ciphertext, tenantId, r.shop, c), subject_token_type: OFFLINE, requested_token_type: OFFLINE, expiring: "1" });
    await client.query(`UPDATE tenant_shopify_connections SET token_ciphertext=$2, refresh_ciphertext=COALESCE($3, refresh_ciphertext),
        token_expires_at=$4, refresh_expires_at=COALESCE($5, refresh_expires_at), updated_at=now() WHERE tenant_id=$1`,
      [tenantId, ...grantColumns(grant, tenantId, r.shop, c)]);
    await client.query("COMMIT");
    return { row: r, token: grant.access_token };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally { client.release(); }
}
/** Shopify answered with this token again, so a connection marked 'error' is working. */
/** Keep the saved store name and currency in step with Shopify (the name shows in the owner's dashboard). */
async function rememberShopInfo(tenantId: string, row: ConnectionRow, shop?: { name?: string; currencyCode?: string } | null) {
  const name = shop?.name?.trim(), currency = shop?.currencyCode ?? null;
  if (!name || (name === row.shop_name && (!currency || currency === row.currency))) return;
  await pool.query("UPDATE tenant_shopify_connections SET shop_name=$2, currency=COALESCE($3, currency), updated_at=now() WHERE tenant_id=$1 AND shop=$4",
    [tenantId, name, currency, row.shop]).catch(() => undefined);
  row.shop_name = name; if (currency) row.currency = currency;
}
async function markWorking(tenantId: string, row: ConnectionRow) {
  if (row.status === "error") await pool.query("UPDATE tenant_shopify_connections SET status='connected', last_error=NULL, updated_at=now() WHERE tenant_id=$1 AND status='error'", [tenantId]).catch(() => undefined);
}

async function graphql(shop: string, token: string, c: ShopifyConfig, query: string, variables?: object): Promise<any> {
  const res = await fetcher(`https://${shop}/admin/api/${c.apiVersion}/graphql.json`, { method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token }, body: JSON.stringify({ query, variables }) });
  if (res.status === 401 || res.status === 403) throw new ShopifyError("not_connected");
  if (!res.ok) throw new ShopifyError("provider");
  const json = await res.json() as { data?: any; errors?: unknown };
  if (json.errors || !json.data) throw new ShopifyError("provider");
  return json.data;
}

export type ShopifyKpis = {
  shop: string; shopName: string; currency: string; days: number; since: string;
  sales: number; orders: number; averageOrder: number; units: number; refundedOrders: number; productCount: number | null;
  daily: Array<{ date: string; sales: number; orders: number }>;
  topProducts: Array<{ title: string; units: number; sales: number }>;
  recentOrders: Array<{ name: string; createdAt: string; total: number; status: string }>;
  fetchedAt: string; truncated: boolean;
};
const kpiCache = new Map<string, { at: number; days: number; data: ShopifyKpis }>();
const CACHE_MS = 10 * 60 * 1000;

/** Store KPIs for the last 7, 30 or 60 days (read_orders only reaches back 60 days). */
export async function shopifyKpis(tenantId: string, days: number, force = false): Promise<ShopifyKpis> {
  const c = shopifyConfig(); if (!c) throw new ShopifyError("configuration");
  const cached = kpiCache.get(tenantId);
  if (!force && cached && cached.days === days && Date.now() - cached.at < CACHE_MS) return cached.data;
  const since = new Date(Date.now() - days * 864e5); since.setUTCHours(0, 0, 0, 0);
  const sinceDay = since.toISOString().slice(0, 10);
  const orders: any[] = []; let after: string | null = null, truncated = false;
  let row!: ConnectionRow, token!: string;
  try {
    ({ row, token } = await storeAccess(tenantId, c));
    for (let page = 0; page < 10; page++) {
      const data: any = await graphql(row.shop, token, c, `query($q: String!, $after: String) {
        orders(first: 250, after: $after, query: $q, sortKey: CREATED_AT, reverse: true) {
          pageInfo { hasNextPage endCursor }
          nodes { name createdAt cancelledAt displayFinancialStatus
            currentTotalPriceSet { shopMoney { amount currencyCode } }
            lineItems(first: 50) { nodes { title currentQuantity originalTotalSet { shopMoney { amount } } } } } } }`,
        { q: `created_at:>=${sinceDay}`, after });
      orders.push(...data.orders.nodes);
      if (!data.orders.pageInfo.hasNextPage) break;
      after = data.orders.pageInfo.endCursor; if (page === 9) truncated = true;
    }
  } catch (e) {
    if (e instanceof ShopifyError && e.reason === "not_connected") { await pool.query("UPDATE tenant_shopify_connections SET status='error', last_error='Shopify refused the saved access. Reconnect the store.', updated_at=now() WHERE tenant_id=$1 AND status='connected'", [tenantId]); }
    throw e;
  }
  await markWorking(tenantId, row);
  const counts = await graphql(row.shop, token, c, `{ productsCount { count } shop { name currencyCode } }`).catch(() => null);
  await rememberShopInfo(tenantId, row, counts?.shop);
  const live = orders.filter((o) => !o.cancelledAt);
  const money = (o: any) => Number(o.currentTotalPriceSet?.shopMoney?.amount ?? 0);
  const sales = live.reduce((s, o) => s + money(o), 0);
  const byDay = new Map<string, { sales: number; orders: number }>();
  for (let d = new Date(since); d <= new Date(); d = new Date(d.getTime() + 864e5)) byDay.set(d.toISOString().slice(0, 10), { sales: 0, orders: 0 });
  const products = new Map<string, { units: number; sales: number }>();
  let units = 0;
  for (const o of live) {
    const day = byDay.get(o.createdAt.slice(0, 10)); if (day) { day.sales += money(o); day.orders += 1; }
    for (const li of o.lineItems?.nodes ?? []) {
      const q = Number(li.currentQuantity ?? 0); units += q;
      const p = products.get(li.title) ?? { units: 0, sales: 0 }; p.units += q; p.sales += Number(li.originalTotalSet?.shopMoney?.amount ?? 0); products.set(li.title, p);
    }
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  const data: ShopifyKpis = {
    shop: row.shop, shopName: row.shop_name ?? row.shop, currency: row.currency ?? live[0]?.currentTotalPriceSet?.shopMoney?.currencyCode ?? "USD",
    days, since: sinceDay, sales: round(sales), orders: live.length, averageOrder: live.length ? round(sales / live.length) : 0, units,
    refundedOrders: live.filter((o) => /REFUNDED/.test(o.displayFinancialStatus ?? "")).length,
    productCount: counts?.productsCount?.count ?? null,
    daily: [...byDay].map(([date, v]) => ({ date, sales: round(v.sales), orders: v.orders })),
    topProducts: [...products].map(([title, v]) => ({ title, units: v.units, sales: round(v.sales) })).sort((a, b) => b.sales - a.sales).slice(0, 5),
    recentOrders: orders.slice(0, 8).map((o) => ({ name: o.name, createdAt: o.createdAt, total: round(money(o)), status: o.cancelledAt ? "CANCELLED" : o.displayFinancialStatus ?? "" })),
    fetchedAt: new Date().toISOString(), truncated,
  };
  kpiCache.set(tenantId, { at: Date.now(), days, data });
  return data;
}

// Public catalog for the business's app shop: active products that are on the Online Store, with
// variants and a cart link. Checkout stays on Shopify: the app sends buyers to {storeUrl}/cart/{variant}:{qty},...
// Cached per business so app traffic doesn't reach Shopify on every open.
export type ShopifyCatalog = {
  shop: { name: string; currency: string; storeUrl: string; cartUrl: string };
  products: Array<{
    id: string; handle: string; title: string; type: string; url: string; price: number; compareAtPrice: number | null; available: boolean;
    image: string | null; images: string[]; options: Array<{ name: string; values: string[] }>;
    variants: Array<{ id: string; title: string; price: number; compareAtPrice: number | null; available: boolean; options: Record<string, string>; image: string | null }>;
  }>;
  fetchedAt: string;
};
const catalogCache = new Map<string, { at: number; data: ShopifyCatalog }>();
const CATALOG_MS = 5 * 60 * 1000;
const numericId = (gid: string) => gid.split("/").pop() ?? gid;
const money = (v: unknown) => (v == null || v === "" ? null : Math.round(Number(v) * 100) / 100);

export async function shopifyCatalog(tenantId: string): Promise<ShopifyCatalog> {
  const c = shopifyConfig(); if (!c) throw new ShopifyError("configuration");
  const cached = catalogCache.get(tenantId);
  if (cached && Date.now() - cached.at < CATALOG_MS) return cached.data;
  const { row, token } = await storeAccess(tenantId, c);
  const data = await graphql(row.shop, token, c, `{
    shop { name currencyCode primaryDomain { url } }
    products(first: 100, query: "status:active", sortKey: PUBLISHED_AT, reverse: true) { nodes {
      id handle title productType onlineStoreUrl
      featuredImage { url } images(first: 8) { nodes { url } }
      options { name values }
      variants(first: 100) { nodes { id title price compareAtPrice availableForSale selectedOptions { name value } image { url } } } } } }`);
  await markWorking(tenantId, row);
  await rememberShopInfo(tenantId, row, data.shop);
  const storeUrl = String(data.shop?.primaryDomain?.url ?? `https://${row.shop}`).replace(/\/$/, "");
  const products = (data.products?.nodes ?? [])
    .filter((p: any) => p.onlineStoreUrl) // Only what the store itself sells online.
    .map((p: any) => {
      const variants = (p.variants?.nodes ?? []).map((v: any) => ({
        id: numericId(v.id), title: v.title, price: money(v.price) ?? 0, compareAtPrice: money(v.compareAtPrice), available: !!v.availableForSale,
        options: Object.fromEntries((v.selectedOptions ?? []).map((o: any) => [o.name, o.value])), image: v.image?.url ?? null,
      }));
      const prices = variants.map((v: any) => v.price);
      const cheapest = variants.reduce((a: any, v: any) => (!a || v.price < a.price ? v : a), null);
      return {
        id: numericId(p.id), handle: p.handle, title: p.title, type: p.productType ?? "", url: p.onlineStoreUrl,
        price: prices.length ? Math.min(...prices) : 0, compareAtPrice: cheapest?.compareAtPrice ?? null,
        available: variants.some((v: any) => v.available),
        image: p.featuredImage?.url ?? p.images?.nodes?.[0]?.url ?? null, images: (p.images?.nodes ?? []).map((i: any) => i.url),
        // Shopify gives single-variant products a "Title" option with "Default Title"; the app has nothing to pick there.
        options: (p.options ?? []).filter((o: any) => !(o.name === "Title" && o.values?.length === 1 && o.values[0] === "Default Title")),
        variants,
      };
    });
  const catalog: ShopifyCatalog = {
    shop: { name: data.shop?.name ?? row.shop_name ?? row.shop, currency: data.shop?.currencyCode ?? row.currency ?? "USD", storeUrl, cartUrl: `${storeUrl}/cart/` },
    products, fetchedAt: new Date().toISOString(),
  };
  catalogCache.set(tenantId, { at: Date.now(), data: catalog });
  return catalog;
}
