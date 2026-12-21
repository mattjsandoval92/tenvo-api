/* The owner's week-by-week loyalty numbers: who joined, who came back and earned, what was redeemed.
   Weeks start Monday in the business's own time zone. */
import { pool } from "@workspace/db";
import { rewardNames } from "./loyalty-rewards";

export type LoyaltyWeek = {
  week: string; // Monday, YYYY-MM-DD, business time
  joins: number;
  guestsEarning: number;
  returningGuests: number;
  pointsEarned: number;
  redemptions: number;
  pointsRedeemed: number;
  walletCards: number;
};

export function validZone(zone: unknown): string {
  if (typeof zone !== "string" || !zone) return "UTC";
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return zone; } catch { return "UTC"; }
}

const num = (v: unknown) => Number(v ?? 0);

export async function loyaltyWeeks(tenantId: string, count: number) {
  const weeks = Math.min(26, Math.max(1, Math.trunc(count) || 8));
  const zone = validZone((await pool.query("SELECT timezone FROM tenants WHERE id=$1", [tenantId])).rows[0]?.timezone);
  const result = await pool.query(
    `WITH bounds AS (
       SELECT gs AS start_local,
              gs AT TIME ZONE $3 AS s,
              (gs + interval '7 days') AT TIME ZONE $3 AS e
         FROM generate_series(
           date_trunc('week', now() AT TIME ZONE $3) - (($2::int - 1) * interval '7 days'),
           date_trunc('week', now() AT TIME ZONE $3),
           interval '7 days') gs
     ),
     earning AS (
       SELECT member_id, occurred_at AS at, (points_units - reversed_units)::bigint AS units
         FROM pos_purchases WHERE tenant_id=$1 AND member_id IS NOT NULL AND points_units - reversed_units > 0
       UNION ALL
       SELECT member_id, created_at, COALESCE(earned_units::bigint, 0)
         FROM shift4_events WHERE tenant_id=$1 AND outcome='applied' AND member_id IS NOT NULL AND COALESCE(earned_units::bigint, 0) > 0
     )
     SELECT to_char(b.start_local, 'YYYY-MM-DD') AS week,
       (SELECT count(*) FROM members m WHERE m.tenant_id=$1 AND m.created_at >= b.s AND m.created_at < b.e) AS joins,
       (SELECT count(DISTINCT x.member_id) FROM earning x WHERE x.at >= b.s AND x.at < b.e) AS guests_earning,
       (SELECT count(DISTINCT x.member_id) FROM earning x
          WHERE x.at >= b.s AND x.at < b.e
            AND EXISTS (SELECT 1 FROM earning y WHERE y.member_id = x.member_id AND y.at < b.s)) AS returning_guests,
       (SELECT COALESCE(sum(x.units), 0) FROM earning x WHERE x.at >= b.s AND x.at < b.e) AS earned_units,
       (SELECT count(*) FROM purchase_point_redemptions r WHERE r.tenant_id=$1 AND r.created_at >= b.s AND r.created_at < b.e) AS redemptions,
       (SELECT COALESCE(sum(r.points), 0) FROM purchase_point_redemptions r WHERE r.tenant_id=$1 AND r.created_at >= b.s AND r.created_at < b.e) AS points_redeemed,
       b.s AS starts_at, b.e AS ends_at
     FROM bounds b ORDER BY b.start_local`,
    [tenantId, weeks, zone],
  );
  const rows = result.rows;
  // Wallet cards come from week 2's table, which may not be migrated yet.
  const wallet = new Map<string, number>();
  if (rows.length) {
    try {
      const w = await pool.query(
        `SELECT to_char(date_trunc('week', created_at AT TIME ZONE $2), 'YYYY-MM-DD') AS week, count(*) AS n
           FROM wallet_passes WHERE tenant_id=$1 AND created_at >= $3 GROUP BY 1`,
        [tenantId, zone, rows[0].starts_at],
      );
      for (const r of w.rows) wallet.set(r.week, num(r.n));
    } catch (error: any) { if (error?.code !== "42P01") throw error; }
  }
  const list: LoyaltyWeek[] = rows.map((r) => ({
    week: r.week,
    joins: num(r.joins),
    guestsEarning: num(r.guests_earning),
    returningGuests: num(r.returning_guests),
    pointsEarned: Math.floor(num(r.earned_units) / 100),
    redemptions: num(r.redemptions),
    pointsRedeemed: num(r.points_redeemed),
    walletCards: wallet.get(r.week) ?? 0,
  }));
  const current = rows[rows.length - 1];
  const top = current
    ? await pool.query(
        `SELECT reward_id, count(*) AS n FROM purchase_point_redemptions
          WHERE tenant_id=$1 AND created_at >= $2 AND created_at < $3
          GROUP BY reward_id ORDER BY count(*) DESC, reward_id LIMIT 5`,
        [tenantId, current.starts_at, current.ends_at],
      )
    : { rows: [] as any[] };
  const names = await rewardNames(tenantId);
  const totals = await pool.query(
    "SELECT count(*) AS members FROM members WHERE tenant_id=$1 AND status='active'", [tenantId]);
  return {
    timezone: zone,
    members: num(totals.rows[0]?.members),
    weeks: list,
    topRewards: top.rows.map((r) => ({ id: r.reward_id as string, name: names.get(r.reward_id) ?? r.reward_id, count: num(r.n) })),
  };
}
