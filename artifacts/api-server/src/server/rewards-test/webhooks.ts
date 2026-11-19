import type { Request, Response } from "express";
import { pool, type PoolClient } from "@workspace/db";
import {
  parseSquareLoyaltyNotification,
  squareLoyaltyAccountId,
  type SquareNotification,
} from "../square/webhooks";
import { WORKSPACE_KEY } from "./store";
import { configuration } from "./provider";

export const REWARDS_TEST_EVENT_NAME = "rewards-test.loyalty.changed";

type RewardsWebhookResult =
  | "accepted"
  | "duplicate"
  | "collision"
  | "ignored"
  | "not_rewards";

export function parseRewardsTestNotification(rawBody: Buffer): SquareNotification | null {
  return parseSquareLoyaltyNotification(rawBody);
}

async function findRewardsWorkspace() {
  const result = await pool.query(
    `SELECT id,environment,synthetic,merchant_id,location_id,program_id,account_id
       FROM rewards_test_workspaces
      WHERE key=$1 AND environment='sandbox' AND synthetic=true`,
    [WORKSPACE_KEY],
  );
  return result.rows[0] as {
    id: string; environment: string; synthetic: boolean;
    merchant_id: string; location_id: string; program_id: string; account_id: string | null;
  } | undefined;
}

function notificationScope(
  notification: SquareNotification,
  workspace: { program_id: string; account_id: string | null },
): { scope: "account" | "program"; accountId: string | null } | null {
  if (notification.type.startsWith("loyalty.program.")) {
    return notification.data?.id === workspace.program_id
      ? { scope: "program", accountId: null }
      : null;
  }
  if (notification.type.startsWith("loyalty.promotion.")) {
    const object = notification.data?.object;
    const promotion = object?.loyalty_promotion ?? object;
    const programId = promotion?.loyalty_program_id ?? promotion?.program_id;
    // Promotion payloads do not consistently include the program reference.
    // The merchant is already pinned to this one synthetic Sandbox workspace.
    return typeof programId === "string" && programId !== workspace.program_id
      ? null
      : { scope: "program", accountId: null };
  }
  const accountId = squareLoyaltyAccountId(notification);
  return accountId && accountId === workspace.account_id
    ? { scope: "account", accountId }
    : null;
}

export async function persistRewardsTestNotification(
  notification: SquareNotification,
): Promise<RewardsWebhookResult> {
  const current = await findRewardsWorkspace();
  if (!current || current.merchant_id !== notification.merchant_id) {
    const retired = await pool.query(`SELECT id FROM rewards_test_workspaces WHERE merchant_id=$1
      AND environment='sandbox' AND synthetic=true AND retired_at IS NOT NULL LIMIT 1`, [notification.merchant_id]);
    return retired.rowCount ? "ignored" : "not_rewards";
  }
  const config = configuration();
  if (!config.enabled || config.missing.length || current.merchant_id !== config.merchantId
    || current.location_id !== config.locationId) return "ignored";
  const target = notificationScope(notification, current);
  if (!target) return "ignored";

  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN");
    const locked = await client.query(
      `SELECT id,environment,synthetic,merchant_id,location_id,program_id,account_id
         FROM rewards_test_workspaces
        WHERE id=$1 AND key=$2 AND environment='sandbox' AND synthetic=true
        FOR UPDATE`,
      [current.id, WORKSPACE_KEY],
    );
    const workspace = locked.rows[0];
    if (!workspace || workspace.merchant_id !== notification.merchant_id
      || workspace.location_id !== config.locationId) {
      await client.query("COMMIT");
      return "ignored";
    }
    const verifiedTarget = notificationScope(notification, workspace);
    if (!verifiedTarget || verifiedTarget.scope !== target.scope
      || verifiedTarget.accountId !== target.accountId) {
      await client.query("COMMIT");
      return "ignored";
    }
    const inserted = await client.query(
      `INSERT INTO rewards_test_webhook_events
        (workspace_id,environment,merchant_id,event_id,event_type,event_created_at,loyalty_account_id,scope)
       VALUES($1,'sandbox',$2,$3,$4,$5,$6,$7)
       ON CONFLICT(environment,event_id) DO NOTHING
       RETURNING id`,
      [workspace.id, notification.merchant_id, notification.event_id, notification.type,
        notification.created_at, verifiedTarget.accountId, verifiedTarget.scope],
    );
    if (inserted.rowCount) {
      await client.query("COMMIT");
      return "accepted";
    }
    const prior = await client.query(
      `SELECT workspace_id,merchant_id FROM rewards_test_webhook_events
        WHERE environment='sandbox' AND event_id=$1`,
      [notification.event_id],
    );
    await client.query("COMMIT");
    return prior.rows[0]?.workspace_id === workspace.id
      && prior.rows[0]?.merchant_id === notification.merchant_id
      ? "duplicate"
      : "collision";
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function latestRewardsTestCursor(workspaceId: string): Promise<string> {
  const result = await pool.query(
    `SELECT COALESCE(max(id),0)::text AS cursor
       FROM rewards_test_webhook_events
      WHERE workspace_id=$1 AND environment='sandbox'`,
    [workspaceId],
  );
  return result.rows[0]?.cursor ?? "0";
}

export function parseRewardsTestCursor(header: string | undefined, query: unknown): string | null {
  if (query !== undefined && typeof query !== "string") return null;
  const value = header ?? (typeof query === "string" ? query : "0");
  if (!/^\d{1,19}$/.test(value) || BigInt(value) > 9223372036854775807n) return null;
  return value;
}

async function readRewardsTestUpdates(workspaceId: string, accountId: string, after: string) {
  return pool.query(
    `SELECT id::text AS id,event_type,event_created_at,scope
       FROM rewards_test_webhook_events
      WHERE workspace_id=$1 AND environment='sandbox' AND id>$2::bigint
        AND (loyalty_account_id=$3 OR scope='program')
      ORDER BY id ASC LIMIT 100`,
    [workspaceId, after, accountId],
  );
}

export function streamRewardsTestUpdates(
  req: Request,
  res: Response,
  input: {
    workspaceId: string;
    accountId: string;
    after: string;
    deviceId?: string;
  },
): void {
  let cursor = input.after;
  let stopped = false;
  let pollTimer: NodeJS.Timeout | undefined;
  let maxTimer: NodeJS.Timeout | undefined;
  let heartbeatAt = Date.now();
  const startedAt = Date.now();
  const stop = () => {
    stopped = true;
    if (pollTimer) clearTimeout(pollTimer);
    if (maxTimer) clearTimeout(maxTimer);
  };
  res.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-store, private",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    "X-Content-Type-Options": "nosniff",
  });
  res.flushHeaders();
  res.write("retry: 3000\n: stream-ready\n\n");
  res.on("close", stop);

  const poll = async (): Promise<void> => {
    if (stopped || res.writableEnded) return;
    if (Date.now() - startedAt > 55_000) {
      res.end();
      return;
    }
    try {
      const config = configuration();
      if (!config.enabled || config.missing.length) { res.end(); return; }
      const activeWorkspace = await pool.query(`SELECT id FROM rewards_test_workspaces
        WHERE id=$1 AND key=$2 AND retired_at IS NULL AND merchant_id=$3 AND location_id=$4`,
      [input.workspaceId, WORKSPACE_KEY, config.merchantId, config.locationId]);
      if (!activeWorkspace.rowCount) { res.end(); return; }
      if (input.deviceId) {
        const active = await pool.query(
          `SELECT id FROM rewards_test_devices
            WHERE id=$1 AND workspace_id=$2 AND revoked_at IS NULL AND expires_at>now()`,
          [input.deviceId, input.workspaceId],
        );
        if (!active.rowCount) {
          res.end();
          return;
        }
      }
      const events = await readRewardsTestUpdates(input.workspaceId, input.accountId, cursor);
      for (const event of events.rows) {
        if (stopped || res.writableEnded) return;
        cursor = event.id;
        res.write(`id: ${event.id}\nevent: ${REWARDS_TEST_EVENT_NAME}\ndata: ${JSON.stringify({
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
      req.log.warn({
        operation: "rewards_test_event_stream",
        errorType: error instanceof Error ? error.name : typeof error,
      }, "Rewards-test event stream stopped after a storage error");
      res.end();
    }
  };
  void poll();
  maxTimer = setTimeout(() => {
    if (!stopped && !res.writableEnded) res.end();
  }, 55_000);
}
