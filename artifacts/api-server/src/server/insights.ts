/* Insights: app usage events from member apps, API timing per minute, and the KPI queries behind
   the platform-admin Insights page. Raw events are kept 400 days; the page reads them directly
   (indexed by business and time), which is plenty at today's volume. */
import type { NextFunction, Request, Response } from "express";
import { pool } from "@workspace/db";

export async function ensureInsights() {
  await pool.query(`
  CREATE TABLE IF NOT EXISTS app_events(
    id bigserial PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    member_id uuid REFERENCES members(id) ON DELETE SET NULL,
    device_id text NOT NULL CHECK (length(device_id) BETWEEN 8 AND 64),
    session_id text NOT NULL CHECK (length(session_id) BETWEEN 8 AND 64),
    name text NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,47}$'),
    screen text CHECK (length(screen) <= 80),
    props jsonb,
    app_version text CHECK (length(app_version) <= 40),
    platform text CHECK (platform IN ('ios','android','web')),
    occurred_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now());
  CREATE INDEX IF NOT EXISTS app_events_tenant_time_idx ON app_events(tenant_id, occurred_at);
  CREATE INDEX IF NOT EXISTS app_events_tenant_name_time_idx ON app_events(tenant_id, name, occurred_at);
  CREATE TABLE IF NOT EXISTS api_request_minutes(
    minute timestamptz NOT NULL,
    area text NOT NULL,
    requests integer NOT NULL DEFAULT 0,
    errors integer NOT NULL DEFAULT 0,
    slow integer NOT NULL DEFAULT 0,
    total_ms bigint NOT NULL DEFAULT 0,
    PRIMARY KEY(minute, area));`);
}

/* ---------- Event intake ---------- */

export const EVENT_NAME = /^[a-z][a-z0-9_]{0,47}$/;
const ID = /^[A-Za-z0-9_-]{8,64}$/;
export const MAX_BATCH = 50;

export type IncomingBatch = {
  deviceId: string; sessionId: string; appVersion: string | null; platform: "ios" | "android" | "web" | null;
  events: Array<{ name: string; screen: string | null; props: Record<string, unknown> | null; at: Date }>;
};

/** Validates a batch from an app. Drops bad events rather than failing the whole batch. */
export function parseBatch(body: unknown, now = new Date()): IncomingBatch | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.deviceId !== "string" || !ID.test(b.deviceId)) return null;
  if (typeof b.sessionId !== "string" || !ID.test(b.sessionId)) return null;
  if (!Array.isArray(b.events) || b.events.length === 0 || b.events.length > MAX_BATCH) return null;
  const platform = b.platform === "ios" || b.platform === "android" || b.platform === "web" ? b.platform : null;
  const appVersion = typeof b.appVersion === "string" ? b.appVersion.slice(0, 40) : null;
  const events: IncomingBatch["events"] = [];
  for (const raw of b.events) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as Record<string, unknown>;
    if (typeof e.name !== "string" || !EVENT_NAME.test(e.name)) continue;
    const screen = typeof e.screen === "string" ? e.screen.slice(0, 80) : null;
    let props: Record<string, unknown> | null = null;
    if (e.props && typeof e.props === "object" && !Array.isArray(e.props)) {
      const json = JSON.stringify(e.props);
      if (json.length <= 1024) props = e.props as Record<string, unknown>;
    }
    // Apps queue events offline; accept a week back, and clamp clocks that run ahead.
    const t = typeof e.at === "string" || typeof e.at === "number" ? new Date(e.at) : now;
    const at = Number.isNaN(t.getTime()) || t.getTime() < now.getTime() - 7 * 864e5 ? null : t.getTime() > now.getTime() + 5 * 60e3 ? now : t;
    if (!at) continue;
    events.push({ name: e.name, screen, props, at });
  }
  return events.length ? { deviceId: b.deviceId, sessionId: b.sessionId, appVersion, platform, events } : null;
}

export async function storeBatch(tenantId: string, memberId: string | null, batch: IncomingBatch) {
  const values: unknown[] = [];
  const rows = batch.events.map((e, i) => {
    const o = i * 6;
    values.push(e.name, e.screen, e.props ? JSON.stringify(e.props) : null, e.at, batch.deviceId, batch.sessionId);
    return `($${o + 1}::text,$${o + 2}::text,$${o + 3}::jsonb,$${o + 4}::timestamptz,$${o + 5}::text,$${o + 6}::text)`;
  });
  const base = values.length;
  values.push(tenantId, memberId, batch.appVersion, batch.platform);
  await pool.query(
    `INSERT INTO app_events(tenant_id,member_id,app_version,platform,name,screen,props,occurred_at,device_id,session_id)
     SELECT $${base + 1}::uuid,$${base + 2}::uuid,$${base + 3}::text,$${base + 4}::text,v.name,v.screen,v.props,v.at,v.device,v.session
     FROM (VALUES ${rows.join(",")}) AS v(name,screen,props,at,device,session)`,
    values,
  );
}

/* ---------- API timing ---------- */

type Bucket = { requests: number; errors: number; slow: number; totalMs: number };
const buckets = new Map<string, Bucket>();
const SLOW_MS = 1000;

export function areaOf(path: string) {
  if (path.startsWith("/api/admin") || path.startsWith("/api/platform") || path.startsWith("/api/staff")) return "dashboard";
  if (path.startsWith("/api/")) return "app";
  return null;
}

/** Counts API requests per minute: total, server errors, slow (over 1 s) and time spent. */
export function requestTiming(req: Request, res: Response, next: NextFunction) {
  const area = areaOf(req.path);
  if (!area || req.method === "OPTIONS") return next();
  const started = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const minute = new Date(Math.floor(Date.now() / 60e3) * 60e3).toISOString();
    const key = `${minute}|${area}`;
    const b = buckets.get(key) ?? { requests: 0, errors: 0, slow: 0, totalMs: 0 };
    b.requests++;
    if (res.statusCode >= 500) b.errors++;
    if (ms > SLOW_MS) b.slow++;
    b.totalMs += ms;
    buckets.set(key, b);
  });
  next();
}

export async function flushTiming() {
  if (!buckets.size) return;
  const entries = [...buckets.entries()];
  buckets.clear();
  for (const [key, b] of entries) {
    const [minute, area] = key.split("|");
    await pool.query(
      `INSERT INTO api_request_minutes(minute,area,requests,errors,slow,total_ms) VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT(minute,area) DO UPDATE SET requests=api_request_minutes.requests+EXCLUDED.requests,
       errors=api_request_minutes.errors+EXCLUDED.errors, slow=api_request_minutes.slow+EXCLUDED.slow,
       total_ms=api_request_minutes.total_ms+EXCLUDED.total_ms`,
      [minute, area, b.requests, b.errors, b.slow, Math.round(b.totalMs)],
    ).catch(() => undefined);
  }
}

export async function pruneInsights() {
  await pool.query("DELETE FROM app_events WHERE occurred_at < now() - interval '400 days'").catch(() => undefined);
  await pool.query("DELETE FROM api_request_minutes WHERE minute < now() - interval '90 days'").catch(() => undefined);
}

/* ---------- KPI queries ---------- */

const num = (v: unknown) => Number(v ?? 0);
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

/** One business, over the last `days` days, compared with the `days` before that. */
export async function tenantInsights(tenantId: string, days: number) {
  // Only queries that compare periods take the day count.
  const q = (sql: string) => pool.query(sql, sql.includes("$2") ? [tenantId, days] : [tenantId]).then((r) => r.rows);
  const [members] = await q(`SELECT
      count(*) FILTER (WHERE status='active') AS total,
      count(*) FILTER (WHERE created_at >= now() - make_interval(days => $2)) AS new_now,
      count(*) FILTER (WHERE created_at >= now() - make_interval(days => $2*2) AND created_at < now() - make_interval(days => $2)) AS new_before
    FROM members WHERE tenant_id=$1`);
  const memberDaily = await q(`SELECT d::date AS day, count(m.id) AS n
    FROM generate_series((now() - make_interval(days => $2 - 1))::date, now()::date, interval '1 day') d
    LEFT JOIN members m ON m.tenant_id=$1 AND m.created_at::date = d::date
    GROUP BY d ORDER BY d`);
  const [signedIn] = await q(`SELECT
      count(DISTINCT member_id) FILTER (WHERE last_used_at >= now() - interval '30 days') AS mau,
      count(DISTINCT member_id) FILTER (WHERE last_used_at >= now() - interval '7 days') AS wau
    FROM member_sessions WHERE tenant_id=$1 AND revoked_at IS NULL`);

  const [usage] = await q(`SELECT
      count(DISTINCT device_id) FILTER (WHERE occurred_at >= now() - make_interval(days => $2)) AS users_now,
      count(DISTINCT device_id) FILTER (WHERE occurred_at < now() - make_interval(days => $2)) AS users_before,
      count(DISTINCT session_id) FILTER (WHERE occurred_at >= now() - make_interval(days => $2)) AS sessions_now,
      count(DISTINCT session_id) FILTER (WHERE occurred_at < now() - make_interval(days => $2)) AS sessions_before,
      count(*) FILTER (WHERE name='screen_view' AND occurred_at >= now() - make_interval(days => $2)) AS views_now,
      count(*) FILTER (WHERE name='screen_view' AND occurred_at < now() - make_interval(days => $2)) AS views_before,
      count(DISTINCT device_id) FILTER (WHERE occurred_at >= now() - interval '1 day') AS dau,
      min(occurred_at) AS first_event
    FROM app_events WHERE tenant_id=$1 AND occurred_at >= now() - make_interval(days => $2*2)`);
  const usageDaily = await q(`SELECT d::date AS day, count(DISTINCT e.device_id) AS users, count(DISTINCT e.session_id) AS sessions
    FROM generate_series((now() - make_interval(days => $2 - 1))::date, now()::date, interval '1 day') d
    LEFT JOIN app_events e ON e.tenant_id=$1 AND e.occurred_at >= d AND e.occurred_at < d + interval '1 day'
    GROUP BY d ORDER BY d`);
  const screens = await q(`SELECT screen, count(*) AS views, count(DISTINCT device_id) AS users
    FROM app_events WHERE tenant_id=$1 AND name='screen_view' AND screen IS NOT NULL AND occurred_at >= now() - make_interval(days => $2)
    GROUP BY screen ORDER BY views DESC LIMIT 8`);
  const actions = await q(`SELECT name, count(*) AS n, count(DISTINCT device_id) AS users
    FROM app_events WHERE tenant_id=$1 AND name NOT IN ('screen_view','app_open','app_background') AND name NOT LIKE 'signup_%'
      AND occurred_at >= now() - make_interval(days => $2)
    GROUP BY name ORDER BY n DESC LIMIT 8`);
  const funnelRows = await q(`SELECT name, count(DISTINCT device_id) AS n FROM app_events
    WHERE tenant_id=$1 AND occurred_at >= now() - make_interval(days => $2)
      AND name IN ('app_open','signup_started','signup_code_sent','signup_code_entered','signup_completed')
    GROUP BY name`);
  const funnel = ["app_open", "signup_started", "signup_code_sent", "signup_code_entered", "signup_completed"]
    .map((step) => ({ step, devices: num(funnelRows.find((r) => r.name === step)?.n) }));
  // Of the devices first seen 8-14 days ago, how many came back in the last 7 days.
  const [retention] = await q(`WITH firsts AS (
      SELECT device_id, min(occurred_at) AS first_at FROM app_events WHERE tenant_id=$1 GROUP BY device_id)
    SELECT count(*) AS cohort,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM app_events e WHERE e.tenant_id=$1 AND e.device_id=f.device_id
        AND e.occurred_at >= now() - interval '7 days')) AS returned
    FROM firsts f WHERE first_at >= now() - interval '14 days' AND first_at < now() - interval '7 days'`);
  const versions = await q(`SELECT coalesce(app_version,'unknown') AS version, count(DISTINCT device_id) AS devices
    FROM app_events WHERE tenant_id=$1 AND occurred_at >= now() - interval '7 days'
    GROUP BY 1 ORDER BY devices DESC LIMIT 5`);

  const [club] = await q(`SELECT
      (SELECT count(*) FROM event_rsvps WHERE tenant_id=$1 AND created_at >= now() - make_interval(days => $2)) AS rsvps,
      (SELECT count(*) FROM club_check_ins WHERE tenant_id=$1 AND checked_in_at >= now() - make_interval(days => $2)) AS check_ins,
      (SELECT count(*) FROM events WHERE tenant_id=$1 AND start_at >= now()) AS upcoming,
      (SELECT count(*) FROM memberships WHERE tenant_id=$1 AND status='active') AS active_memberships,
      (SELECT count(*) FROM memberships WHERE tenant_id=$1 AND created_at >= now() - make_interval(days => $2)) AS new_memberships`);

  const total = num(members.total);
  return {
    days,
    members: { total, new: num(members.new_now), newBefore: num(members.new_before), daily: memberDaily.map((r) => num(r.n)) },
    signedIn: { mau: num(signedIn.mau), wau: num(signedIn.wau), share: pct(num(signedIn.mau), total) },
    usage: {
      tracking: !!usage.first_event,
      firstEvent: usage.first_event,
      users: num(usage.users_now), usersBefore: num(usage.users_before),
      sessions: num(usage.sessions_now), sessionsBefore: num(usage.sessions_before),
      screenViews: num(usage.views_now), screenViewsBefore: num(usage.views_before),
      dau: num(usage.dau),
      dailyUsers: usageDaily.map((r) => num(r.users)),
      dailySessions: usageDaily.map((r) => num(r.sessions)),
      screens: screens.map((r) => ({ screen: r.screen as string, views: num(r.views), users: num(r.users) })),
      actions: actions.map((r) => ({ name: r.name as string, count: num(r.n), users: num(r.users) })),
      funnel,
      retention: { cohort: num(retention.cohort), returned: num(retention.returned), rate: pct(num(retention.returned), num(retention.cohort)) },
      versions: versions.map((r) => ({ version: r.version as string, devices: num(r.devices) })),
    },
    club: {
      rsvps: num(club.rsvps), checkIns: num(club.check_ins), upcomingEvents: num(club.upcoming),
      activeMemberships: num(club.active_memberships), newMemberships: num(club.new_memberships),
    },
  };
}

/** API health across the platform (all businesses share one API). */
export async function apiHealth(days: number) {
  const rows = (await pool.query(`SELECT d::date AS day, coalesce(sum(m.requests),0) AS requests, coalesce(sum(m.errors),0) AS errors,
      coalesce(sum(m.slow),0) AS slow, coalesce(sum(m.total_ms),0) AS total_ms
    FROM generate_series((now() - make_interval(days => $1 - 1))::date, now()::date, interval '1 day') d
    LEFT JOIN api_request_minutes m ON m.minute >= d AND m.minute < d + interval '1 day'
    GROUP BY d ORDER BY d`, [days])).rows;
  const areas = (await pool.query(`SELECT area, sum(requests) AS requests, sum(errors) AS errors, sum(slow) AS slow, sum(total_ms) AS total_ms
    FROM api_request_minutes WHERE minute >= now() - make_interval(days => $1) GROUP BY area`, [days])).rows;
  const sum = (k: string) => rows.reduce((a, r) => a + num(r[k]), 0);
  const requests = sum("requests");
  return {
    tracking: requests > 0,
    requests,
    errorRate: pct(sum("errors"), requests),
    slowRate: pct(sum("slow"), requests),
    avgMs: requests ? Math.round(sum("total_ms") / requests) : null,
    dailyRequests: rows.map((r) => num(r.requests)),
    dailyErrorRate: rows.map((r) => (num(r.requests) ? (num(r.errors) / num(r.requests)) * 100 : 0)),
    areas: areas.map((a) => ({ area: a.area as string, requests: num(a.requests), errorRate: pct(num(a.errors), num(a.requests)), avgMs: num(a.requests) ? Math.round(num(a.total_ms) / num(a.requests)) : null })),
  };
}

/** Every business side by side. */
export async function platformInsights(days: number) {
  const rows = (await pool.query(`SELECT t.id, t.name, t.slug,
      (SELECT count(*) FROM members m WHERE m.tenant_id=t.id AND m.status='active') AS members,
      (SELECT count(*) FROM members m WHERE m.tenant_id=t.id AND m.created_at >= now() - make_interval(days => $1)) AS new_members,
      (SELECT count(DISTINCT s.member_id) FROM member_sessions s WHERE s.tenant_id=t.id AND s.revoked_at IS NULL AND s.last_used_at >= now() - interval '30 days') AS mau,
      (SELECT count(DISTINCT e.device_id) FROM app_events e WHERE e.tenant_id=t.id AND e.occurred_at >= now() - make_interval(days => $1)) AS app_users,
      (SELECT max(e.occurred_at) FROM app_events e WHERE e.tenant_id=t.id) AS last_event
    FROM tenants t WHERE t.status='active' ORDER BY members DESC, t.name`, [days])).rows;
  return rows.map((r) => ({
    id: r.id as string, name: r.name as string, slug: r.slug as string,
    members: num(r.members), newMembers: num(r.new_members), mau: num(r.mau), appUsers: num(r.app_users), lastEvent: r.last_event,
  }));
}
