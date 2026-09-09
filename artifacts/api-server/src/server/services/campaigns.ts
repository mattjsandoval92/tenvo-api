import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { logger } from "../../lib/logger";

type Row = Record<string, any>;
type ExpoMessage = { to: string; title: string; body: string; data: { url: string; campaignId: string } };
type ExpoTicket = { status: "ok" | "error"; details?: { error?: string }; message?: string };
export type TriggerRunSummary = { evaluated: number; eligible: number; sent: number; quiet: number; disabled: number; duplicateOrCooldown: number };

const rows = (result: { rows: unknown[] }) => result.rows as Row[];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hourWindow = (now: Date) => now.toISOString().slice(0, 13);

export function localHour(now: Date, timezone: string): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "2-digit", hour12: false }).format(now)) % 24;
}

function inQuietHours(hour: number, quiet: Row): boolean {
  if (hour >= 21 || hour < 9) return true;
  const start = Number(quiet.start ?? 21);
  const end = Number(quiet.end ?? 9);
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

async function sendExpoBatch(messages: ExpoMessage[], fetcher: typeof fetch): Promise<ExpoTicket[]> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const response = await fetcher("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(messages),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Expo returned ${response.status}`);
      const payload = await response.json() as { data?: ExpoTicket[] | ExpoTicket };
      return Array.isArray(payload.data) ? payload.data : [payload.data ?? { status: "error" }];
    } catch (error) {
      if (attempt === 3) throw error;
      await sleep(250 * 2 ** attempt);
    }
  }
  return [];
}

function eligibilitySql(type: string, config: Row, now: Date) {
  if (type === "signup") return sql`m.created_at >= ${new Date(now.getTime() - Number(config.withinDays ?? 1) * 86400000)}`;
  if (type === "visit_count") return sql`(SELECT count(*) FROM redemptions r WHERE r.tenant_id=m.tenant_id AND r.member_id=m.id) = ${Number(config.count ?? config.nth ?? 1)}`;
  if (type === "birthday") return sql`m.birthday IS NOT NULL AND to_char(m.birthday, 'MM-DD') = ${new Intl.DateTimeFormat("en-US", { timeZone: String(config.timezone ?? "UTC"), month: "2-digit", day: "2-digit" }).format(now).replace("/", "-")}`;
  if (type === "days_inactive") return sql`COALESCE((SELECT max(r.redeemed_at) FROM redemptions r WHERE r.tenant_id=m.tenant_id AND r.member_id=m.id), m.created_at) <= ${new Date(now.getTime() - Number(config.days ?? 30) * 86400000)}`;
  if (type === "period_start") return sql`EXISTS (SELECT 1 FROM memberships ms WHERE ms.tenant_id=m.tenant_id AND ms.member_id=m.id AND ms.status='active' AND ms.current_period_start >= ${new Date(now.getTime() - 86400000)} AND ms.current_period_start <= ${now})`;
  if (type === "location_visit") return sql`(SELECT count(*) FROM redemptions r WHERE r.tenant_id=m.tenant_id AND r.member_id=m.id AND r.location_id=${String(config.locationId ?? "")}) = 1`;
  return sql`false`;
}

export async function runCampaignTriggers(options: { now?: Date; fetcher?: typeof fetch } = {}): Promise<TriggerRunSummary> {
  const now = options.now ?? new Date();
  const fetcher = options.fetcher ?? fetch;
  const summary: TriggerRunSummary = { evaluated: 0, eligible: 0, sent: 0, quiet: 0, disabled: 0, duplicateOrCooldown: 0 };
  await db.execute(sql`UPDATE campaign_sends cs SET resulting_redemption_id = match.id FROM LATERAL (
    SELECT r.id FROM redemptions r WHERE r.tenant_id=cs.tenant_id AND r.member_id=cs.member_id
      AND r.redeemed_at >= cs.sent_at AND r.redeemed_at < cs.sent_at + interval '7 days' ORDER BY r.redeemed_at LIMIT 1
  ) match WHERE cs.resulting_redemption_id IS NULL`);
  const active = rows(await db.execute(sql`SELECT c.*, t.timezone FROM campaigns c JOIN tenants t ON t.id=c.tenant_id WHERE c.active=true`));
  for (const campaign of active) {
    summary.evaluated += 1;
    if (campaign.trigger_type === "manual") continue;
    if (inQuietHours(localHour(now, campaign.timezone), campaign.quiet_hours ?? {})) { summary.quiet += 1; continue; }
    const eligible = rows(await db.execute(sql`SELECT m.id AS member_id, d.id AS device_id, d.expo_push_token
      FROM members m JOIN member_devices d ON d.member_id=m.id AND d.tenant_id=m.tenant_id AND d.disabled_at IS NULL
      WHERE m.tenant_id=${campaign.tenant_id} AND m.status='active' AND ${eligibilitySql(campaign.trigger_type, { ...(campaign.trigger_config ?? {}), timezone: campaign.timezone }, now)}
      AND NOT EXISTS (SELECT 1 FROM campaign_sends cs WHERE cs.campaign_id=${campaign.id} AND cs.member_id=m.id
        AND cs.sent_at > ${new Date(now.getTime() - Number(campaign.cooldown_days ?? 0) * 86400000)})`));
    summary.eligible += eligible.length;
    for (let offset = 0; offset < eligible.length; offset += 100) {
      const batch = eligible.slice(offset, offset + 100);
      const tickets = await sendExpoBatch(batch.map((item) => ({ to: item.expo_push_token, title: campaign.title, body: campaign.body, data: { url: campaign.deep_link, campaignId: campaign.id } })), fetcher);
      for (let index = 0; index < batch.length; index += 1) {
        const item = batch[index]; const ticket = tickets[index];
        if (ticket?.status === "error" && ticket.details?.error === "DeviceNotRegistered") {
          await db.execute(sql`UPDATE member_devices SET disabled_at=${now} WHERE id=${item.device_id}`);
          summary.disabled += 1; continue;
        }
        if (ticket?.status !== "ok") continue;
        const inserted = await db.execute(sql`INSERT INTO campaign_sends (tenant_id,campaign_id,member_id,channel,trigger_window,sent_at)
          VALUES (${campaign.tenant_id},${campaign.id},${item.member_id},'push',${hourWindow(now)},${now})
          ON CONFLICT DO NOTHING RETURNING id`);
        if (inserted.rows.length) summary.sent += 1; else summary.duplicateOrCooldown += 1;
      }
    }
  }
  logger.info({ ...summary, runHour: hourWindow(now) }, "Campaign trigger run completed");
  return summary;
}