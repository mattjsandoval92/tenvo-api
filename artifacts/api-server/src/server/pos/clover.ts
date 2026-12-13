// Clover connection for any business. The owner connects their Clover account with Clover OAuth (v2,
// authorization code); Tenvo keeps encrypted access and refresh tokens and listens to Clover's order webhooks.
// Each paid order becomes a purchase in the shared intake (./purchases.ts); a refunded or deleted order is
// voided. Nothing is written to Clover.
//
// Switched off until these secrets exist: CLOVER_APP_ID, CLOVER_APP_SECRET, CLOVER_WEBHOOK_AUTH_CODE and
// POS_TOKEN_KEY. CLOVER_ENV=production uses live Clover; anything else uses Clover's sandbox.
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Request as ExpressRequest, Response as ExpressResponse } from "express";
import { pool } from "@workspace/db";
import { absoluteUrl } from "../../config/base-urls";
import { logger } from "../../lib/logger";
import { openToken, sealToken, sha256, tokenKey } from "../token-crypto";
import { recordPosPurchase, voidPosPurchase } from "./purchases";

export class CloverError extends Error {
  constructor(readonly reason: string) { super(reason); }
}

export function cloverConfig(env = process.env) {
  const appId = env.CLOVER_APP_ID?.trim(), appSecret = env.CLOVER_APP_SECRET?.trim(), authCode = env.CLOVER_WEBHOOK_AUTH_CODE?.trim();
  const key = tokenKey(env.POS_TOKEN_KEY);
  if (!appId || !appSecret || !authCode || !key) return null;
  const live = env.CLOVER_ENV?.trim() === "production";
  return {
    appId, appSecret, authCode, key, live,
    web: live ? "https://www.clover.com" : "https://sandbox.dev.clover.com",
    api: live ? "https://api.clover.com" : "https://apisandbox.dev.clover.com",
    redirectUri: absoluteUrl("api", "/api/admin/pos/clover/callback"),
  };
}
type CloverConfig = NonNullable<ReturnType<typeof cloverConfig>>;
const requireConfig = () => { const c = cloverConfig(); if (!c) throw new CloverError("not_configured"); return c; };

// Tests swap the network for a fake Clover.
type Fetch = (url: string, init?: RequestInit) => Promise<globalThis.Response>;
const realFetch: Fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
let fetcher: Fetch = realFetch;
export function setCloverFetchForTests(f?: Fetch) { fetcher = f ?? realFetch; }

export async function ensurePos() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tenant_pos_connections (
      tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, provider text NOT NULL, merchant_id text,
      token_ciphertext text, refresh_ciphertext text, token_expires_at timestamptz,
      status text NOT NULL DEFAULT 'disconnected', connected_at timestamptz, last_error text,
      updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id, provider),
      CONSTRAINT tenant_pos_connections_status_check CHECK (status IN ('connected','disconnected','error')));
    CREATE INDEX IF NOT EXISTS tenant_pos_connections_merchant ON tenant_pos_connections(provider, merchant_id);
    CREATE TABLE IF NOT EXISTS pos_oauth_states (
      state_hash text PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, provider text NOT NULL,
      owner_id uuid NOT NULL, session_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL, consumed_at timestamptz);
    CREATE TABLE IF NOT EXISTS pos_purchases (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      provider text NOT NULL, external_id text NOT NULL, member_id uuid REFERENCES members(id) ON DELETE SET NULL,
      amount_cents integer NOT NULL, eligible_cents integer NOT NULL, currency text NOT NULL DEFAULT 'USD',
      occurred_at timestamptz NOT NULL, status text NOT NULL, points_units integer NOT NULL DEFAULT 0,
      reversed_units integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), voided_at timestamptz,
      CONSTRAINT pos_purchases_tenant_provider_external UNIQUE (tenant_id, provider, external_id),
      CONSTRAINT pos_purchases_status_check CHECK (status IN ('applied','unmatched','no_points','voided')),
      CONSTRAINT pos_purchases_amounts_check CHECK (amount_cents >= 0 AND eligible_cents >= 0 AND eligible_cents <= amount_cents));
    CREATE INDEX IF NOT EXISTS pos_purchases_member ON pos_purchases(tenant_id, member_id);`);
}

const bindFor = (tenantId: string, merchantId: string) => `${tenantId}:clover:${merchantId}`;

export async function cloverStatus(tenantId: string) {
  const row = (await pool.query(
    "SELECT merchant_id,status,connected_at,last_error FROM tenant_pos_connections WHERE tenant_id=$1 AND provider='clover'", [tenantId])).rows[0];
  const c = cloverConfig();
  return {
    configured: !!c, sandbox: c ? !c.live : null,
    status: (row?.status ?? "disconnected") as "connected" | "disconnected" | "error",
    merchantId: row?.status === "connected" ? row.merchant_id : null,
    connectedAt: row?.connected_at ?? null,
    lastError: row?.last_error ?? null,
  };
}

export async function beginCloverAuthorization(tenantId: string, ownerId: string, sessionId: string) {
  const c = requireConfig();
  const state = randomBytes(32).toString("base64url");
  await pool.query("DELETE FROM pos_oauth_states WHERE expires_at < now() - interval '1 day'");
  await pool.query(
    "INSERT INTO pos_oauth_states(state_hash,tenant_id,provider,owner_id,session_hash,expires_at) VALUES($1,$2,'clover',$3,$4,now()+interval '10 minutes')",
    [sha256(state), tenantId, ownerId, sha256(sessionId)]);
  const url = new URL(`${c.web}/oauth/v2/authorize`);
  url.searchParams.set("client_id", c.appId);
  url.searchParams.set("redirect_uri", c.redirectUri);
  url.searchParams.set("state", state);
  return url.toString();
}

type Tokens = { access_token: string; access_token_expiration?: number; refresh_token?: string; refresh_token_expiration?: number };
async function tokenCall(c: CloverConfig, path: string, body: Record<string, string>): Promise<Tokens> {
  const r = await fetcher(`${c.api}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new CloverError("provider");
  const t = await r.json() as Tokens;
  if (typeof t?.access_token !== "string" || !t.access_token) throw new CloverError("provider");
  return t;
}
const expiry = (seconds?: number) => (Number.isFinite(seconds) && seconds! > 0 ? new Date(seconds! * 1000) : null);

const MERCHANT_RE = /^[A-Z0-9]{8,20}$/;
export async function completeCloverAuthorization(tenantId: string, ownerId: string, sessionId: string, query: Record<string, unknown>) {
  const c = requireConfig();
  const state = typeof query.state === "string" ? query.state : "", code = typeof query.code === "string" ? query.code : "";
  const merchantId = typeof query.merchant_id === "string" ? query.merchant_id : "";
  if (!state || !code || code.length > 512 || !MERCHANT_RE.test(merchantId)) throw new CloverError("invalid_request");
  const used = (await pool.query(
    `UPDATE pos_oauth_states SET consumed_at=now() WHERE state_hash=$1 AND tenant_id=$2 AND provider='clover' AND owner_id=$3 AND session_hash=$4
       AND consumed_at IS NULL AND expires_at > now() RETURNING state_hash`, [sha256(state), tenantId, ownerId, sha256(sessionId)])).rows[0];
  if (!used) throw new CloverError("expired");
  const taken = (await pool.query(
    "SELECT 1 FROM tenant_pos_connections WHERE provider='clover' AND merchant_id=$1 AND status='connected' AND tenant_id<>$2", [merchantId, tenantId])).rows[0];
  if (taken) throw new CloverError("merchant_in_use");
  const t = await tokenCall(c, "/oauth/v2/token", { client_id: c.appId, client_secret: c.appSecret, code });
  const bind = bindFor(tenantId, merchantId);
  await pool.query(
    `INSERT INTO tenant_pos_connections(tenant_id,provider,merchant_id,token_ciphertext,refresh_ciphertext,token_expires_at,status,connected_at,last_error,updated_at)
       VALUES($1,'clover',$2,$3,$4,$5,'connected',now(),NULL,now())
     ON CONFLICT (tenant_id,provider) DO UPDATE SET merchant_id=EXCLUDED.merchant_id, token_ciphertext=EXCLUDED.token_ciphertext,
       refresh_ciphertext=EXCLUDED.refresh_ciphertext, token_expires_at=EXCLUDED.token_expires_at, status='connected',
       connected_at=now(), last_error=NULL, updated_at=now()`,
    [tenantId, merchantId, sealToken(t.access_token, bind, c.key), t.refresh_token ? sealToken(t.refresh_token, bind, c.key) : null, expiry(t.access_token_expiration)]);
}

export async function disconnectClover(tenantId: string) {
  await pool.query(
    `UPDATE tenant_pos_connections SET status='disconnected', token_ciphertext=NULL, refresh_ciphertext=NULL, token_expires_at=NULL, updated_at=now()
      WHERE tenant_id=$1 AND provider='clover'`, [tenantId]);
}

/** A usable access token, refreshed when it is about to expire. */
async function accessToken(c: CloverConfig, conn: any): Promise<string> {
  const bind = bindFor(conn.tenant_id, conn.merchant_id);
  const expiresAt = conn.token_expires_at ? new Date(conn.token_expires_at).getTime() : Infinity;
  if (expiresAt - Date.now() > 60_000) return openToken(conn.token_ciphertext, bind, c.key);
  if (!conn.refresh_ciphertext) throw new CloverError("expired");
  const t = await tokenCall(c, "/oauth/v2/refresh", { client_id: c.appId, refresh_token: openToken(conn.refresh_ciphertext, bind, c.key) });
  await pool.query(
    `UPDATE tenant_pos_connections SET token_ciphertext=$3, refresh_ciphertext=COALESCE($4,refresh_ciphertext), token_expires_at=$5, updated_at=now()
      WHERE tenant_id=$1 AND provider='clover' AND merchant_id=$2`,
    [conn.tenant_id, conn.merchant_id, sealToken(t.access_token, bind, c.key), t.refresh_token ? sealToken(t.refresh_token, bind, c.key) : null, expiry(t.access_token_expiration)]);
  return t.access_token;
}

type CloverList<T> = { elements?: T[] };
type CloverOrder = {
  id: string; createdTime?: number; currency?: string; paymentState?: string;
  payments?: CloverList<{ amount?: number; taxAmount?: number; result?: string }>;
  customers?: CloverList<{ id?: string; phoneNumbers?: CloverList<{ phoneNumber?: string }>; emailAddresses?: CloverList<{ emailAddress?: string }> }>;
};

/** Turns one Clover order into a purchase, a void, or nothing (still open). Exported for tests. */
export async function applyCloverOrder(tenantId: string, order: CloverOrder) {
  const state = order.paymentState ?? "";
  if (state === "REFUNDED" || state === "CREDITED") return voidPosPurchase(tenantId, "clover", order.id);
  if (state !== "PAID") return null;
  const paid = (order.payments?.elements ?? []).filter((p) => p.result === "SUCCESS");
  const amount = paid.reduce((s, p) => s + Math.max(0, Math.trunc(p.amount ?? 0)), 0);
  const tax = paid.reduce((s, p) => s + Math.max(0, Math.trunc(p.taxAmount ?? 0)), 0);
  const customer = order.customers?.elements?.[0];
  return recordPosPurchase({
    tenantId, provider: "clover", externalId: order.id,
    amountCents: amount, eligibleCents: Math.max(0, amount - tax),
    currency: order.currency ?? "USD",
    occurredAt: new Date(order.createdTime ?? Date.now()),
    customer: customer ? {
      phone: customer.phoneNumbers?.elements?.[0]?.phoneNumber ?? null,
      email: customer.emailAddresses?.elements?.[0]?.emailAddress ?? null,
    } : undefined,
  });
}

async function fetchOrder(c: CloverConfig, conn: any, orderId: string): Promise<CloverOrder | null> {
  const token = await accessToken(c, conn);
  const url = `${c.api}/v3/merchants/${encodeURIComponent(conn.merchant_id)}/orders/${encodeURIComponent(orderId)}?expand=payments,customers.phoneNumbers,customers.emailAddresses`;
  const r = await fetcher(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  if (r.status === 404) return null;
  if (!r.ok) throw new CloverError(r.status === 401 ? "expired" : "provider");
  return await r.json() as CloverOrder;
}

const ID_RE = /^[A-Z0-9]{8,20}$/;
function sameSecret(a: string, b: string) {
  const x = Buffer.from(sha256(a)), y = Buffer.from(sha256(b));
  return timingSafeEqual(x, y);
}

/**
 * POST /api/webhooks/clover. Clover sends the auth code from the app's webhook settings in X-Clover-Auth.
 * The first call carries only a verificationCode to paste back into Clover's dashboard; it is logged once.
 */
export async function cloverWebhookHandler(req: ExpressRequest, res: ExpressResponse) {
  const c = cloverConfig();
  const body = (req.body ?? {}) as { verificationCode?: unknown; merchants?: Record<string, { objectId?: string; type?: string }[]> };
  if (typeof body.verificationCode === "string" && !req.get("x-clover-auth")) {
    // Clover's one-time setup call, before the auth code exists. It carries no data.
    logger.info({ event: "clover_webhook_verification", verificationCode: body.verificationCode.slice(0, 80) }, "Clover webhook verification code");
    res.sendStatus(200); return;
  }
  if (!c) { res.sendStatus(503); return; }
  const auth = req.get("x-clover-auth") ?? "";
  if (!auth || !sameSecret(auth, c.authCode)) { res.sendStatus(401); return; }
  const merchants = body.merchants && typeof body.merchants === "object" ? body.merchants : {};
  let failed = false;
  for (const [merchantId, events] of Object.entries(merchants).slice(0, 50)) {
    if (!ID_RE.test(merchantId) || !Array.isArray(events)) continue;
    const conn = (await pool.query(
      "SELECT * FROM tenant_pos_connections WHERE provider='clover' AND merchant_id=$1 AND status='connected'", [merchantId])).rows[0];
    if (!conn) continue;
    const orderIds = new Map<string, string>();
    for (const e of events.slice(0, 200)) {
      const m = typeof e?.objectId === "string" ? /^O:([A-Z0-9]{8,20})$/.exec(e.objectId) : null;
      if (m) orderIds.set(m[1], e.type === "DELETE" ? "DELETE" : (orderIds.get(m[1]) ?? "UPSERT"));
    }
    for (const [orderId, kind] of orderIds) {
      try {
        if (kind === "DELETE") { await voidPosPurchase(conn.tenant_id, "clover", orderId); continue; }
        const order = await fetchOrder(c, conn, orderId);
        if (order) await applyCloverOrder(conn.tenant_id, order);
        else await voidPosPurchase(conn.tenant_id, "clover", orderId);
      } catch (error) {
        failed = true;
        const reason = error instanceof CloverError ? error.reason : "error";
        logger.warn({ event: "clover_order_failed", tenantId: conn.tenant_id, reason }, "Clover order could not be applied");
        if (reason === "expired") await pool.query(
          "UPDATE tenant_pos_connections SET status='error', last_error='Clover sign-in expired. Reconnect Clover.', updated_at=now() WHERE tenant_id=$1 AND provider='clover'", [conn.tenant_id]);
      }
    }
  }
  // A failure asks Clover to retry; purchases already recorded are not counted twice.
  res.sendStatus(failed ? 500 : 200);
}
