// Rewards a business offers for points. Each business keeps its own list in
// loyalty_rewards. A business that has never saved a list gets the starter
// rewards below, which are the rewards every business had before this existed.
import { pool } from "@workspace/db";

type Query = { query: typeof pool.query };

export type LoyaltyReward = {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  points: number;
  active: boolean;
};

export const STARTER_REWARDS: readonly LoyaltyReward[] = [
  { id: "fries", sku: "FRIES", name: "Fries", description: null, points: 150, active: true },
  { id: "classic-burger", sku: "CLASSIC_BURGER", name: "Classic Burger", points: 300, description: null, active: true },
];

export const MAX_REWARDS = 20;
// Until the loyalty_rewards migration runs, every business reads as having the starter rewards.
async function missingTableIsEmpty(read: () => Promise<{ rows: any[] }>): Promise<{ rows: any[] }> {
  try {
    return await read();
  } catch (error) {
    if ((error as { code?: string })?.code === "42P01") return { rows: [] };
    throw error;
  }
}

const skuOf = (key: string) => key.toUpperCase().replace(/-/g, "_");

/** Every reward the business has saved, in order, or the starter rewards if it has none. */
export async function tenantRewards(
  tenantId: string | undefined,
  options: { includeInactive?: boolean } = {},
  db: Query = pool,
): Promise<{ rewards: LoyaltyReward[]; starter: boolean }> {
  if (!tenantId) return { rewards: [], starter: false };
  const result = await missingTableIsEmpty(() => db.query(
    `SELECT reward_key,name,description,points,active FROM loyalty_rewards
      WHERE tenant_id=$1 ORDER BY sort_order, created_at`,
    [tenantId],
  ));
  if (!result.rows.length) return { rewards: STARTER_REWARDS.map((r) => ({ ...r })), starter: true };
  const rewards = result.rows
    .filter((row) => options.includeInactive || row.active)
    .map((row) => ({
      id: row.reward_key as string,
      sku: skuOf(row.reward_key),
      name: row.name as string,
      description: (row.description as string | null) ?? null,
      points: Number(row.points),
      active: Boolean(row.active),
    }));
  return { rewards, starter: false };
}

/** Rewards a member could redeem now, each marked available or not for this balance. */
export async function rewardsForBalance(tenantId: string | undefined, balance: number, db: Query = pool) {
  const { rewards } = await tenantRewards(tenantId, {}, db);
  return rewards.map((reward) => ({ ...reward, available: balance >= reward.points }));
}

/** One active reward by id, used when staff redeem. */
export async function findActiveReward(tenantId: string | undefined, rewardId: unknown, db: Query = pool) {
  if (typeof rewardId !== "string") return undefined;
  const { rewards } = await tenantRewards(tenantId, {}, db);
  return rewards.find((reward) => reward.id === rewardId);
}

/** Names for reward ids in history, including rewards since switched off or renamed. */
export async function rewardNames(tenantId: string | undefined, db: Query = pool): Promise<Map<string, string>> {
  const names = new Map(STARTER_REWARDS.map((r) => [r.id, r.name] as const));
  if (!tenantId) return names;
  const result = await missingTableIsEmpty(() =>
    db.query("SELECT reward_key,name FROM loyalty_rewards WHERE tenant_id=$1", [tenantId]));
  for (const row of result.rows) names.set(row.reward_key, row.name);
  return names;
}

export type RewardInput = { id?: unknown; name?: unknown; description?: unknown; points?: unknown; active?: unknown };
export type CleanReward = { key: string; name: string; description: string | null; points: number; active: boolean };

const keyFromName = (name: string) =>
  name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "reward";

/** Checks a full list from the editor. Returns the cleaned list or a message for the owner. */
export function cleanRewardList(input: unknown): { ok: true; rewards: CleanReward[] } | { ok: false; message: string } {
  if (!Array.isArray(input)) return { ok: false, message: "Send the full list of rewards." };
  if (input.length > MAX_REWARDS) return { ok: false, message: `Keep it to ${MAX_REWARDS} rewards or fewer.` };
  const seen = new Set<string>();
  const rewards: CleanReward[] = [];
  for (const raw of input as RewardInput[]) {
    if (!raw || typeof raw !== "object") return { ok: false, message: "Each reward needs a name and points." };
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (name.length < 1 || name.length > 60) return { ok: false, message: "Reward names must be 1 to 60 characters." };
    const points = typeof raw.points === "number" ? raw.points : Number.NaN;
    if (!Number.isInteger(points) || points < 1 || points > 100000) {
      return { ok: false, message: `Points for "${name}" must be a whole number from 1 to 100,000.` };
    }
    const description = typeof raw.description === "string" && raw.description.trim() ? raw.description.trim() : null;
    if (description && description.length > 160) return { ok: false, message: `Keep the note for "${name}" under 160 characters.` };
    let key = typeof raw.id === "string" && /^[a-z0-9][a-z0-9-]{0,47}$/.test(raw.id) ? raw.id : keyFromName(name);
    if (seen.has(key) && typeof raw.id !== "string") {
      let n = 2;
      while (seen.has(`${key.slice(0, 44)}-${n}`)) n += 1;
      key = `${key.slice(0, 44)}-${n}`;
    }
    if (seen.has(key)) return { ok: false, message: "Two rewards share the same id." };
    seen.add(key);
    rewards.push({ key, name, description, points, active: raw.active !== false });
  }
  return { ok: true, rewards };
}

/**
 * Saves the business's full list. Rewards left out of the list are switched off,
 * not deleted, so past redemptions keep their names.
 */
export async function saveTenantRewards(tenantId: string, rewards: CleanReward[]) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`loyalty-rewards:${tenantId}`]);
    const existing = await client.query("SELECT reward_key FROM loyalty_rewards WHERE tenant_id=$1", [tenantId]);
    const starterMove = existing.rows.length === 0;
    for (const [index, reward] of rewards.entries()) {
      await client.query(
        `INSERT INTO loyalty_rewards(tenant_id,reward_key,name,description,points,active,sort_order)
         VALUES($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT(tenant_id,reward_key) DO UPDATE SET name=EXCLUDED.name,description=EXCLUDED.description,
           points=EXCLUDED.points,active=EXCLUDED.active,sort_order=EXCLUDED.sort_order,updated_at=now()`,
        [tenantId, reward.key, reward.name, reward.description, reward.points, reward.active, index],
      );
    }
    const kept = rewards.map((r) => r.key);
    await client.query(
      `UPDATE loyalty_rewards SET active=false,sort_order=1000+sort_order,updated_at=now()
        WHERE tenant_id=$1 AND NOT (reward_key = ANY($2::text[])) AND active`,
      [tenantId, kept],
    );
    // The first save replaces the starter rewards. Starter rewards left out are kept, switched off,
    // so their names still show in history.
    if (starterMove) {
      for (const starter of STARTER_REWARDS) {
        if (kept.includes(starter.id)) continue;
        await client.query(
          `INSERT INTO loyalty_rewards(tenant_id,reward_key,name,points,active,sort_order)
           VALUES($1,$2,$3,$4,false,1000) ON CONFLICT DO NOTHING`,
          [tenantId, starter.id, starter.name, starter.points],
        );
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return tenantRewards(tenantId, { includeInactive: true });
}
