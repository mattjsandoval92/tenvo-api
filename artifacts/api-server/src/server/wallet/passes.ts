// Wallet cards: one per member per business. Holds what goes on the card and keeps cards in step
// with point balances (balances change in several places, so a small sync compares and pushes).
import { randomBytes } from "node:crypto";
import { pool } from "@workspace/db";
import { getOrCreateMemberIdentification } from "../services/member-identification";
import { normalizeBrandTokens } from "../brand-manager";
import { presetOf } from "../tenant-modules";
import { tenantRewards } from "../loyalty-rewards";
import { logger } from "../../lib/logger";

export type WalletPassRow = {
  id: string;
  tenant_id: string;
  member_id: string;
  serial_number: string;
  auth_token: string;
  last_points: string | number;
  google_object_issued: boolean;
  updated_at: Date;
};

export type WalletCard = {
  serialNumber: string;
  authToken: string;
  updatedAt: Date;
  tenant: { id: string; slug: string; name: string };
  brand: { primary: string; onPrimary: string; text: string; logoUrl: string | null; markUrl: string | null };
  member: { id: string; name: string };
  points: number;
  lookupCode: string;
  qrPayload: string;
  rewards: { id: string; name: string; description: string | null; points: number }[];
  next: { name: string; points: number; needed: number } | null;
  ready: { name: string; points: number }[];
  joinPath: string;
};

const isMissingTable = (error: unknown) => (error as { code?: string })?.code === "42P01";

/** Points in whole units (100 ledger units = 1 point), by member, for one business. */
export async function memberPoints(tenantId: string, memberIds?: string[]): Promise<Map<string, number>> {
  const result = await pool.query(
    `SELECT (b->>0)::jsonb->>1 AS member_id, (b->>1)::bigint AS units
       FROM shift4_ledgers l, jsonb_array_elements(l.state->'balances') b
      WHERE l.tenant_id=$1::uuid AND (b->>0)::jsonb->>0 = $2::text
        AND ($3::text[] IS NULL OR (b->>0)::jsonb->>1 = ANY($3::text[]))`,
    [tenantId, tenantId, memberIds ?? null],
  );
  return new Map(result.rows.map((row) => [row.member_id as string, Math.floor(Number(row.units) / 100)]));
}

/** The member's wallet card row, made the first time they ask for one. */
export async function ensureWalletPass(tenantId: string, memberId: string): Promise<WalletPassRow> {
  const points = (await memberPoints(tenantId, [memberId])).get(memberId) ?? 0;
  const result = await pool.query(
    `INSERT INTO wallet_passes(tenant_id,member_id,serial_number,auth_token,last_points)
     VALUES($1,$2,$3,$4,$5)
     ON CONFLICT (tenant_id,member_id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id
     RETURNING *`,
    [tenantId, memberId, randomBytes(18).toString("base64url"), randomBytes(24).toString("base64url"), points],
  );
  return result.rows[0] as WalletPassRow;
}

export async function findWalletPass(serialNumber: string): Promise<WalletPassRow | null> {
  try {
    const result = await pool.query("SELECT * FROM wallet_passes WHERE serial_number=$1", [serialNumber]);
    return (result.rows[0] as WalletPassRow | undefined) ?? null;
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}

/** Everything printed on the card, read fresh. Null when the member or business is gone. */
export async function walletCard(pass: WalletPassRow): Promise<WalletCard | null> {
  const found = await pool.query(
    `SELECT t.id,t.slug,t.name,t.brand_tokens,t.features,m.name AS member_name
       FROM tenants t JOIN members m ON m.tenant_id=t.id AND m.id=$2
      WHERE t.id=$1`,
    [pass.tenant_id, pass.member_id],
  );
  const row = found.rows[0];
  if (!row) return null;
  const brand = normalizeBrandTokens(row.brand_tokens, presetOf(row.features));
  const identification = await getOrCreateMemberIdentification(pass.tenant_id, pass.member_id);
  const points = (await memberPoints(pass.tenant_id, [pass.member_id])).get(pass.member_id) ?? 0;
  const { rewards } = await tenantRewards(pass.tenant_id);
  const sorted = [...rewards].sort((a, b) => a.points - b.points);
  const upcoming = sorted.find((reward) => reward.points > points);
  const name = typeof row.member_name === "string" && row.member_name.length >= 2 && !row.member_name.includes("@")
    ? row.member_name
    : "Member";
  return {
    serialNumber: pass.serial_number,
    authToken: pass.auth_token,
    updatedAt: new Date(pass.updated_at),
    tenant: { id: row.id, slug: row.slug, name: row.name },
    brand: {
      primary: brand.colors.primary,
      onPrimary: brand.colors.onPrimary,
      text: brand.colors.text,
      logoUrl: brand.assets?.logoWord?.url ?? brand.assets?.logoMark?.url ?? null,
      markUrl: brand.assets?.logoMark?.url ?? null,
    },
    member: { id: pass.member_id, name },
    points,
    lookupCode: identification.lookupCode,
    qrPayload: `tenvo:member:${identification.qrToken}`,
    rewards: rewards.map(({ id, name: rewardName, description, points: cost }) => ({ id, name: rewardName, description, points: cost })),
    next: upcoming ? { name: upcoming.name, points: upcoming.points, needed: upcoming.points - points } : null,
    ready: sorted.filter((reward) => reward.points <= points).map(({ name: rewardName, points: cost }) => ({ name: rewardName, points: cost })),
    joinPath: `/join/${encodeURIComponent(row.slug)}`,
  };
}

export type WalletChange = { pass: WalletPassRow; points: number };
export type WalletNotifier = (changes: WalletChange[]) => Promise<void>;

let notifier: WalletNotifier | null = null;
/** Set by the wallet routes: tells Apple devices and Google to refresh changed cards. */
export function setWalletNotifier(next: WalletNotifier | null) {
  notifier = next;
}

/**
 * Finds cards whose balance moved (or that were marked stale), records the new balance,
 * and hands them to the notifier. Safe to call often; a missing table means no cards yet.
 */
export async function syncWalletPasses(tenantId?: string): Promise<WalletChange[]> {
  let passes: WalletPassRow[];
  try {
    const result = await pool.query(
      "SELECT * FROM wallet_passes WHERE ($1::uuid IS NULL OR tenant_id=$1) ORDER BY tenant_id",
      [tenantId ?? null],
    );
    passes = result.rows as WalletPassRow[];
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
  const byTenant = new Map<string, WalletPassRow[]>();
  for (const pass of passes) byTenant.set(pass.tenant_id, [...(byTenant.get(pass.tenant_id) ?? []), pass]);
  const changes: WalletChange[] = [];
  for (const [tenant, rows] of byTenant) {
    const balances = await memberPoints(tenant);
    for (const pass of rows) {
      const points = balances.get(pass.member_id) ?? 0;
      if (points === Number(pass.last_points)) continue;
      const updated = await pool.query(
        "UPDATE wallet_passes SET last_points=$2,updated_at=now() WHERE id=$1 AND last_points=$3 RETURNING *",
        [pass.id, points, pass.last_points],
      );
      if (updated.rows[0]) changes.push({ pass: updated.rows[0] as WalletPassRow, points });
    }
  }
  if (changes.length && notifier) await notifier(changes);
  return changes;
}

/** Rewards changed: every card of this business shows a new "next reward", so refresh them all. */
export async function refreshTenantWalletPasses(tenantId: string): Promise<void> {
  try {
    const result = await pool.query(
      "UPDATE wallet_passes SET updated_at=now() WHERE tenant_id=$1 RETURNING *",
      [tenantId],
    );
    const changes = (result.rows as WalletPassRow[]).map((pass) => ({ pass, points: Number(pass.last_points) }));
    if (changes.length && notifier) await notifier(changes);
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
}

/** Fire-and-forget refresh after points change; failures only log. */
export function queueWalletSync(tenantId: string | undefined): void {
  if (!tenantId) return;
  setImmediate(() => {
    syncWalletPasses(tenantId).catch((error) => logger.warn({ err: error, tenantId }, "Wallet card refresh failed"));
  });
}

let timer: NodeJS.Timeout | null = null;
/** Catches balance changes made anywhere (POS imports, staff tools) once a minute. */
export function startWalletSyncWorker(intervalMs = 60_000): void {
  if (timer) return;
  timer = setInterval(() => {
    syncWalletPasses().catch((error) => logger.warn({ err: error }, "Wallet card sync failed"));
  }, intervalMs);
  timer.unref();
}
