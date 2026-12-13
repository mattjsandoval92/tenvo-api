/* Crash and error reporting to Sentry, without the SDK: one HTTPS envelope per error.
   Off unless SENTRY_DSN is set. Never sends request bodies, cookies, headers or member data. */
import type { Request } from "express";

type Dsn = { url: string; auth: string };
let dsn: Dsn | null | undefined;

function parseDsn(): Dsn | null {
  const raw = process.env.SENTRY_DSN?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const project = u.pathname.replace(/^\/+/, "");
    if (!u.username || !/^\d+$/.test(project)) return null;
    return {
      url: `${u.protocol}//${u.host}/api/${project}/envelope/`,
      auth: `Sentry sentry_version=7, sentry_client=tenvo-api/1.0, sentry_key=${u.username}`,
    };
  } catch {
    return null;
  }
}

export const sentryEnabled = () => (dsn === undefined ? (dsn = parseDsn()) : dsn) !== null;

/** Frames from a V8 stack, oldest first, as Sentry expects. */
function frames(stack: string | undefined) {
  return (stack ?? "").split("\n").slice(1, 40).map((line) => {
    const m = /at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line.trim());
    return m ? { function: m[1] ?? "?", filename: m[2], lineno: Number(m[3]), colno: Number(m[4]), in_app: !m[2].includes("node_modules") } : null;
  }).filter(Boolean).reverse();
}

let lastSent = 0;
let sentThisMinute = 0;

export function captureException(error: unknown, req?: Request, tags: Record<string, string> = {}) {
  if (!sentryEnabled() || !dsn) return;
  // At most 30 reports a minute per instance, so an outage cannot flood the quota.
  const now = Date.now();
  if (now - lastSent > 60_000) { lastSent = now; sentThisMinute = 0; }
  if (++sentThisMinute > 30) return;
  const err = error instanceof Error ? error : new Error(String(error));
  const eventId = crypto.randomUUID().replace(/-/g, "");
  const event = {
    event_id: eventId,
    timestamp: now / 1000,
    platform: "node",
    level: "error",
    environment: process.env.NODE_ENV ?? "development",
    release: process.env.REPLIT_DEPLOYMENT_ID || undefined,
    server_name: "tenvo-api",
    tags: { ...tags, ...(req ? { method: req.method, route: req.route?.path ?? req.path.replace(/[0-9a-f-]{36}/gi, ":id") } : {}) },
    exception: { values: [{ type: err.name, value: err.message.slice(0, 500), stacktrace: { frames: frames(err.stack) } }] },
  };
  const body = `${JSON.stringify({ event_id: eventId, sent_at: new Date(now).toISOString() })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}\n`;
  void fetch(dsn.url, {
    method: "POST",
    headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": dsn.auth },
    body,
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
}

export function resetSentryForTests() { dsn = undefined; lastSent = 0; sentThisMinute = 0; }
