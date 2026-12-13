import { afterAll, describe, expect, it } from "vitest";
import { vi } from "vitest";

// The SQL tests need a disposable Postgres with the core tables (see the PR notes); unit tests always run.
const dbUrl = vi.hoisted(() => {
  const url = process.env.INSIGHTS_TEST_DATABASE_URL;
  process.env.DATABASE_URL = url ?? "postgres://placeholder:placeholder@127.0.0.1:1/placeholder";
  return url;
});

const { areaOf, parseBatch, MAX_BATCH } = await import("../src/server/insights");

describe("parseBatch", () => {
  const now = new Date("2026-12-12T12:00:00Z");
  const base = { deviceId: "device-abc-123", sessionId: "session-xyz-1", appVersion: "1.0.2", platform: "ios" };

  it("accepts a valid batch and keeps only good events", () => {
    const b = parseBatch({ ...base, events: [
      { name: "screen_view", screen: "Map", at: "2026-12-12T11:59:00Z" },
      { name: "Bad Name" },
      { name: "directions_tap", props: { barId: "x" } },
    ] }, now)!;
    expect(b.events.map((e) => e.name)).toEqual(["screen_view", "directions_tap"]);
    expect(b.events[1].at).toEqual(now);
    expect(b.platform).toBe("ios");
  });

  it("rejects missing ids, empty and oversized batches", () => {
    expect(parseBatch({ ...base, deviceId: "x", events: [{ name: "a" }] }, now)).toBeNull();
    expect(parseBatch({ ...base, events: [] }, now)).toBeNull();
    expect(parseBatch({ ...base, events: Array.from({ length: MAX_BATCH + 1 }, () => ({ name: "a" })) }, now)).toBeNull();
    expect(parseBatch(null, now)).toBeNull();
  });

  it("drops events older than a week, clamps clocks that run ahead, drops big props", () => {
    const b = parseBatch({ ...base, events: [
      { name: "old", at: "2026-12-01T00:00:00Z" },
      { name: "future", at: "2027-01-01T00:00:00Z" },
      { name: "big", props: { s: "x".repeat(2000) } },
    ] }, now)!;
    expect(b.events.map((e) => e.name)).toEqual(["future", "big"]);
    expect(b.events[0].at).toEqual(now);
    expect(b.events[1].props).toBeNull();
  });

  it("ignores unknown platforms", () => {
    expect(parseBatch({ ...base, platform: "tv", events: [{ name: "a" }] }, now)!.platform).toBeNull();
  });
});

describe("areaOf", () => {
  it("splits dashboard and app traffic, ignores the site", () => {
    expect(areaOf("/api/admin/members")).toBe("dashboard");
    expect(areaOf("/api/platform/insights")).toBe("dashboard");
    expect(areaOf("/api/me/club-events")).toBe("app");
    expect(areaOf("/assets/x.js")).toBeNull();
  });
});

describe.skipIf(!dbUrl)("insights SQL", async () => {
  const { ensureInsights, storeBatch, tenantInsights, platformInsights, apiHealth, requestTiming, flushTiming } = await import("../src/server/insights");
  const { pool } = await import("@workspace/db");
  const T = "11111111-1111-4111-8111-111111111111";
  afterAll(async () => { await pool.end(); });

  it("creates tables, stores events and computes KPIs", async () => {
    await ensureInsights();
    await ensureInsights(); // idempotent
    await pool.query("DELETE FROM app_events");
    const at = (minAgo: number) => new Date(Date.now() - minAgo * 60e3).toISOString();
    for (const [device, session] of [["device-0001", "sess-0001"], ["device-0002", "sess-0002"]]) {
      const b = parseBatch({ deviceId: device, sessionId: session, appVersion: "1.0.2", platform: "ios", events: [
        { name: "app_open", at: at(5) }, { name: "screen_view", screen: "Map", at: at(4) },
        { name: "signup_started", at: at(3) }, { name: "directions_tap", at: at(2) },
      ] })!;
      await storeBatch(T, null, b);
    }
    const k = await tenantInsights(T, 30);
    expect(k.members.total).toBe(41);
    expect(k.members.new).toBe(30);
    expect(k.members.daily).toHaveLength(30);
    expect(k.usage.tracking).toBe(true);
    expect(k.usage.users).toBe(2);
    expect(k.usage.sessions).toBe(2);
    expect(k.usage.screenViews).toBe(2);
    expect(k.usage.screens[0]).toEqual({ screen: "Map", views: 2, users: 2 });
    expect(k.usage.actions[0]).toEqual({ name: "directions_tap", count: 2, users: 2 });
    expect(k.usage.funnel.slice(0, 2)).toEqual([{ step: "app_open", devices: 2 }, { step: "signup_started", devices: 2 }]);
    expect(k.club.upcomingEvents).toBe(1);
    expect(k.signedIn.mau).toBeGreaterThan(0);

    const all = await platformInsights(30);
    expect(all.find((b) => b.id === T)).toMatchObject({ members: 41, appUsers: 2 });
  });

  it("records request timing per minute", async () => {
    const listeners: Array<() => void> = [];
    const res = { statusCode: 500, on: (_: string, fn: () => void) => listeners.push(fn) } as never;
    requestTiming({ path: "/api/me/x", method: "GET" } as never, res, () => undefined);
    listeners.forEach((fn) => fn());
    await flushTiming();
    const h = await apiHealth(7);
    expect(h.requests).toBeGreaterThan(0);
    expect(h.errorRate).toBeGreaterThan(0);
    expect(h.dailyRequests).toHaveLength(7);
  });
});
