import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { pool, type PoolClient } from "@workspace/db";
import { configuration, type SquareEnvironment } from "./provider";

export const SQUARE_LOYALTY_WEBHOOK_EVENTS = [
  "loyalty.event.created",
  "loyalty.account.created",
  "loyalty.account.updated",
  "loyalty.account.deleted",
  "loyalty.program.created",
  "loyalty.program.updated",
  "loyalty.promotion.created",
  "loyalty.promotion.updated",
] as const;

export type SquareLoyaltyWebhookType = typeof SQUARE_LOYALTY_WEBHOOK_EVENTS[number];

export type SquareNotification = {
  merchant_id: string;
  event_id: string;
  type: SquareLoyaltyWebhookType;
  created_at: string;
  data?: {
    id?: string;
    object?: Record<string, any>;
  };
};

const isRecord = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function squareWebhookConfiguration(environment: SquareEnvironment) {
  const prefix = `TENVO_SQUARE_${environment.toUpperCase()}`;
  const keyName = `${prefix}_WEBHOOK_SIGNATURE_KEY`;
  const urlName = `${prefix}_WEBHOOK_NOTIFICATION_URL`;
  const signatureKey = process.env[keyName] ?? "";
  const notificationUrl = process.env[urlName] ?? "";
  const missing: string[] = [];
  let validUrl: URL | null = null;

  if (!signatureKey) missing.push(keyName);
  if (!notificationUrl) missing.push(urlName);
  try {
    validUrl = new URL(notificationUrl);
    const dashboard = new URL(process.env.TENVO_SQUARE_DASHBOARD_URL ?? "");
    if (
      validUrl.protocol !== "https:" ||
      validUrl.pathname !== `/api/webhooks/square/${environment}` ||
      validUrl.search ||
      validUrl.hash ||
      validUrl.username ||
      validUrl.password ||
      validUrl.origin !== dashboard.origin
    ) {
      missing.push(urlName);
    }
  } catch {
    if (notificationUrl) missing.push(urlName);
  }
  return {
    environment,
    keyName,
    urlName,
    signatureKey,
    notificationUrl: missing.includes(urlName) ? null : validUrl?.toString() ?? null,
    missing: [...new Set(missing)],
  };
}

export function verifySquareWebhookSignature(
  rawBody: Buffer,
  signature: string | undefined,
  signatureKey: string,
  notificationUrl: string,
): boolean {
  if (!signature || !signatureKey || !notificationUrl || !Buffer.isBuffer(rawBody)) return false;
  const expected = createHmac("sha256", signatureKey)
    .update(notificationUrl, "utf8")
    .update(rawBody)
    .digest();
  let received: Buffer;
  try {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) return false;
    received = Buffer.from(signature, "base64");
    if (received.toString("base64") !== signature) return false;
  } catch {
    return false;
  }
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function parseSquareLoyaltyNotification(rawBody: Buffer): SquareNotification | null {
  let value: unknown;
  try {
    value = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return null;
  }
  if (!isRecord(value) || !SQUARE_LOYALTY_WEBHOOK_EVENTS.includes(value.type)) return null;
  if (
    typeof value.merchant_id !== "string" || !value.merchant_id ||
    value.merchant_id.length > 191 ||
    typeof value.event_id !== "string" || !value.event_id ||
    value.event_id.length > 191 ||
    typeof value.created_at !== "string" ||
    !Number.isFinite(Date.parse(value.created_at))
  ) return null;
  return value as SquareNotification;
}

export function squareLoyaltyAccountId(notification: SquareNotification): string | null {
  if (notification.type.startsWith("loyalty.program.") || notification.type.startsWith("loyalty.promotion.")) {
    return null;
  }
  const object = notification.data?.object;
  const nested = object?.loyalty_event
    ?? object?.loyalty_account;
  const value = nested?.loyalty_account_id ?? nested?.id
    ?? (notification.type.startsWith("loyalty.account.") ? notification.data?.id : null);
  return typeof value === "string" && value.length > 0 && value.length <= 191 ? value : null;
}

function scopeFor(type: SquareLoyaltyWebhookType, accountId: string | null): "account" | "program" | "tenant" {
  if (type.startsWith("loyalty.program.") || type.startsWith("loyalty.promotion.")) return "program";
  return accountId ? "account" : "tenant";
}

export async function persistSquareLoyaltyNotification(
  environment: SquareEnvironment,
  notification: SquareNotification,
): Promise<"accepted" | "duplicate" | "unmatched" | "collision"> {
  const accountId = squareLoyaltyAccountId(notification);
  const scope = scopeFor(notification.type, accountId);
  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN");
    const connection = await client.query(
      `SELECT tenant_id FROM tenant_square_connections
        WHERE environment=$1 AND merchant_id=$2 AND status='connected'
        FOR SHARE`,
      [environment, notification.merchant_id],
    );
    const tenantId = connection.rows[0]?.tenant_id as string | undefined;
    if (!tenantId) {
      await client.query("COMMIT");
      return "unmatched";
    }
    const inserted = await client.query(
      `INSERT INTO square_webhook_events
        (tenant_id,environment,merchant_id,event_id,event_type,event_created_at,loyalty_account_id,scope)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT(environment,event_id) DO NOTHING
       RETURNING id`,
      [tenantId, environment, notification.merchant_id, notification.event_id,
        notification.type, notification.created_at, accountId, scope],
    );
    if (inserted.rowCount) {
      await client.query("COMMIT");
      return "accepted";
    }
    const prior = await client.query(
      `SELECT tenant_id,merchant_id FROM square_webhook_events
        WHERE environment=$1 AND event_id=$2`,
      [environment, notification.event_id],
    );
    await client.query("COMMIT");
    return prior.rows[0]?.tenant_id === tenantId && prior.rows[0]?.merchant_id === notification.merchant_id
      ? "duplicate"
      : "collision";
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function squareWebhookStatus(tenantId: string, environment: SquareEnvironment) {
  const config = squareWebhookConfiguration(environment);
  try {
    const result = await pool.query(
      `SELECT event_type,received_at FROM square_webhook_events
        WHERE tenant_id=$1 AND environment=$2
        ORDER BY id DESC LIMIT 1`,
      [tenantId, environment],
    );
    const last = result.rows[0];
    return {
      configured: config.missing.length === 0,
      missing: config.missing,
      notificationUrl: config.notificationUrl,
      status: config.missing.length ? "needs_configuration" : last ? "receiving" : "awaiting_first_delivery",
      lastReceivedAt: last?.received_at?.toISOString?.() ?? null,
      lastEventType: last?.event_type ?? null,
    };
  } catch (error) {
    if ((error as { code?: string })?.code !== "42P01") throw error;
    return {
      configured: config.missing.length === 0,
      missing: config.missing,
      notificationUrl: config.notificationUrl,
      status: "storage_unavailable",
      lastReceivedAt: null,
      lastEventType: null,
    };
  }
}

export async function latestSquareWebhookCursor(tenantId: string, environment: SquareEnvironment): Promise<string> {
  try {
    const result = await pool.query(
      `SELECT COALESCE(max(id),0)::text AS cursor FROM square_webhook_events
        WHERE tenant_id=$1 AND environment=$2`,
      [tenantId, environment],
    );
    return result.rows[0]?.cursor ?? "0";
  } catch (error) {
    // Keep existing Square reads usable until the additive event-feed migration is staged.
    if ((error as { code?: string })?.code === "42P01") return "0";
    throw error;
  }
}

async function cursorQuery(sql: string, params: unknown[]): Promise<bigint> {
  try {
    const result = await pool.query(sql, params);
    return BigInt(result.rows[0]?.cursor ?? "0");
  } catch (error) {
    if ((error as { code?: string })?.code === "42P01") return 0n;
    throw error;
  }
}

/** Newest notification row id for one restaurant's connected merchant (any scope). */
export function merchantWebhookCursor(tenantId: string, environment: SquareEnvironment, merchantId: string) {
  return cursorQuery(
    `SELECT COALESCE(max(id),0)::text AS cursor FROM square_webhook_events
      WHERE tenant_id=$1 AND environment=$2 AND merchant_id=$3`,
    [tenantId, environment, merchantId],
  );
}

/**
 * Newest notification row id that can change one loyalty account: its own
 * account/event notifications plus program- and restaurant-wide ones, from the
 * same merchant only. Row ids follow arrival order, so a late or out-of-order
 * notification still moves the cursor; a duplicate delivery inserts no row.
 */
export function accountWebhookCursor(
  tenantId: string,
  environment: SquareEnvironment,
  merchantId: string,
  loyaltyAccountId: string,
  upTo?: bigint,
) {
  // Two index lookups (the account's own rows, then program/restaurant rows)
  // instead of one OR filter that walks every other member's notifications.
  return cursorQuery(
    `SELECT COALESCE(GREATEST(
        (SELECT max(id) FROM square_webhook_events
          WHERE tenant_id=$1 AND environment=$2 AND loyalty_account_id=$4 AND merchant_id=$3
            AND ($5::bigint IS NULL OR id<=$5::bigint)),
        (SELECT max(id) FROM square_webhook_events
          WHERE tenant_id=$1 AND environment=$2 AND merchant_id=$3 AND scope IN ('program','tenant')
            AND ($5::bigint IS NULL OR id<=$5::bigint))
      ),0)::text AS cursor`,
    [tenantId, environment, merchantId, loyaltyAccountId, upTo === undefined ? null : upTo.toString()],
  );
}

/** Newest program- or restaurant-scope notification row id for one merchant. */
export function programWebhookCursor(tenantId: string, environment: SquareEnvironment, merchantId: string) {
  return cursorQuery(
    `SELECT COALESCE(max(id),0)::text AS cursor FROM square_webhook_events
      WHERE tenant_id=$1 AND environment=$2 AND merchant_id=$3 AND scope IN ('program','tenant')`,
    [tenantId, environment, merchantId],
  );
}

export async function readSquareLoyaltyUpdates(
  tenantId: string,
  environment: SquareEnvironment,
  loyaltyAccountId: string,
  after: string,
  merchantId?: string,
) {
  // With a merchant binding, notifications from a previously connected seller
  // (same restaurant, other merchant) are never delivered.
  return pool.query(
    `SELECT id::text AS id,event_type,event_created_at,scope
       FROM square_webhook_events
      WHERE tenant_id=$1 AND environment=$2 AND id>$3::bigint
        AND (loyalty_account_id=$4 OR scope IN ('program','tenant'))
        AND ($5::text IS NULL OR merchant_id=$5)
      ORDER BY id ASC LIMIT 100`,
    [tenantId, environment, after, loyaltyAccountId, merchantId ?? null],
  );
}

type ChannelSubject = { type: "owner" | "member"; id: string };
type SquareChannelClaims = {
  version: 1;
  tenantId: string;
  environment: SquareEnvironment;
  loyaltyAccountId: string;
  subject: ChannelSubject;
  expiresAt: number;
  /** Seller binding: merchant, program and a digest of the phone the account was matched by. */
  binding?: SquareChannelBinding;
};
export type SquareChannelBinding = { merchantId: string; programId: string; phoneDigest: string };

function channelCipherKey(environment: SquareEnvironment): Buffer {
  const config = configuration(environment);
  if (!/^[a-f0-9]{64}$/i.test(config.key)) throw new Error("Square channel encryption is not configured");
  return createHmac("sha256", Buffer.from(config.key, "hex"))
    .update("tenvo-square-loyalty-channel-v1")
    .digest();
}

export function createSquareLoyaltyChannelToken(
  tenantId: string,
  environment: SquareEnvironment,
  loyaltyAccountId: string,
  subject: ChannelSubject,
  binding?: SquareChannelBinding,
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", channelCipherKey(environment), iv);
  cipher.setAAD(Buffer.from(`square-channel:${environment}:${tenantId}:${subject.type}:${subject.id}`));
  const claims: SquareChannelClaims = {
    version: 1,
    tenantId,
    environment,
    loyaltyAccountId,
    subject,
    expiresAt: Date.now() + 60 * 60 * 1000,
    ...(binding ? { binding } : {}),
  };
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(claims), "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

export function verifySquareLoyaltyChannelToken(
  token: string,
  tenantId: string,
  environment: SquareEnvironment,
  subject: ChannelSubject,
): string | null {
  return readSquareLoyaltyChannelToken(token, tenantId, environment, subject)?.loyaltyAccountId ?? null;
}

export function readSquareLoyaltyChannelToken(
  token: string,
  tenantId: string,
  environment: SquareEnvironment,
  subject: ChannelSubject,
): { loyaltyAccountId: string; binding: SquareChannelBinding | null } | null {
  if (typeof token !== "string" || token.length > 2048) return null;
  try {
    const [ivValue, tagValue, bodyValue, ...extra] = token.split(".");
    if (!ivValue || !tagValue || !bodyValue || extra.length) return null;
    const decipher = createDecipheriv("aes-256-gcm", channelCipherKey(environment), Buffer.from(ivValue, "base64url"));
    decipher.setAAD(Buffer.from(`square-channel:${environment}:${tenantId}:${subject.type}:${subject.id}`));
    decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
    const claims = JSON.parse(Buffer.concat([
      decipher.update(Buffer.from(bodyValue, "base64url")),
      decipher.final(),
    ]).toString("utf8")) as SquareChannelClaims;
    if (
      claims.version !== 1 ||
      claims.tenantId !== tenantId ||
      claims.environment !== environment ||
      claims.subject?.type !== subject.type ||
      claims.subject?.id !== subject.id ||
      !Number.isSafeInteger(claims.expiresAt) ||
      claims.expiresAt <= Date.now() ||
      typeof claims.loyaltyAccountId !== "string" ||
      !claims.loyaltyAccountId ||
      claims.loyaltyAccountId.length > 191
    ) return null;
    const binding = claims.binding;
    if (binding !== undefined && (typeof binding?.merchantId !== "string" || typeof binding?.programId !== "string"
      || typeof binding?.phoneDigest !== "string")) return null;
    return { loyaltyAccountId: claims.loyaltyAccountId, binding: binding ?? null };
  } catch {
    return null;
  }
}

export function streamSquareLoyaltyUpdates(
  req: import("express").Request,
  res: import("express").Response,
  input: {
    tenantId: string;
    environment: SquareEnvironment;
    loyaltyAccountId: string;
    after: string;
    /** Only notifications from this merchant are streamed. */
    merchantId?: string;
    /** Re-checked on every poll; the stream closes once it resolves false. */
    stillAuthorized?: () => Promise<boolean>;
  },
): void {
  let cursor = input.after;
  let stopped = false;
  let pollTimer: NodeJS.Timeout | undefined;
  let maxTimer: NodeJS.Timeout | undefined;
  let heartbeatAt = Date.now();
  const stop = () => {
    stopped = true;
    if (pollTimer) clearTimeout(pollTimer);
    if (maxTimer) clearTimeout(maxTimer);
  };
  res.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-store, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write("retry: 3000\n: stream-ready\n\n");
  res.on("close", stop);
  const startedAt = Date.now();

  const poll = async (): Promise<void> => {
    if (stopped || res.writableEnded) return;
    if (Date.now() - startedAt > 55_000) {
      res.end();
      return;
    }
    try {
      if (input.stillAuthorized && !(await input.stillAuthorized())) {
        res.end();
        return;
      }
      if (stopped || res.writableEnded) return;
      const events = await readSquareLoyaltyUpdates(
        input.tenantId,input.environment,input.loyaltyAccountId,cursor,input.merchantId,
      );
      for (const event of events.rows) {
        if (stopped || res.writableEnded) return;
        cursor = event.id;
        res.write(`id: ${event.id}\nevent: square.loyalty.changed\ndata: ${JSON.stringify({
          cursor: event.id,
          eventType: event.event_type,
          createdAt: event.event_created_at?.toISOString?.() ?? event.event_created_at,
          scope: event.scope,
        })}\n\n`);
      }
      if (Date.now() - heartbeatAt >= 15_000) {
        res.write(": heartbeat\n\n");
        heartbeatAt = Date.now();
      }
      pollTimer = setTimeout(() => void poll(), 1_500);
    } catch (error) {
      req.log.warn({ operation: "square_loyalty_stream", environment: input.environment,
        errorType: error instanceof Error ? error.name : typeof error },
      "Square loyalty update stream stopped after a storage error");
      res.end();
    }
  };
  void poll();
  maxTimer = setTimeout(() => {
    if (!stopped && !res.writableEnded) res.end();
  }, 55_000);
}
