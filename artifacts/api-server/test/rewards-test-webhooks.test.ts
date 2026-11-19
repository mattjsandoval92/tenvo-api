import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  connect: vi.fn(),
}));
vi.mock("@workspace/db", () => ({ pool: { query: mocks.query, connect: mocks.connect } }));

import {
  latestRewardsTestCursor,
  parseRewardsTestCursor,
  parseRewardsTestNotification,
  persistRewardsTestNotification,
  REWARDS_TEST_EVENT_NAME,
  streamRewardsTestUpdates,
} from "../src/server/rewards-test/webhooks";

const workspace = {
  id: "workspace-synthetic",
  environment: "sandbox",
  synthetic: true,
  merchant_id: "sandbox-merchant",
  location_id: "sandbox-location",
  program_id: "sandbox-program",
  account_id: "sandbox-account",
};
const notification = (eventId: string, accountId = "sandbox-account") => ({
  merchant_id: "sandbox-merchant",
  event_id: eventId,
  type: "loyalty.event.created" as const,
  created_at: "2026-11-19T12:00:00.000Z",
  data: { object: { loyalty_event: { loyalty_account_id: accountId, points: 999999 } } },
});

describe("Rewards-test Square webhook isolation and replay", () => {
  let storedEvent: { workspace_id: string; merchant_id: string } | null;
  let insertParams: unknown[];
  let transactionQuery: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv("TENVO_REWARDS_TEST_ENABLED", "true");
    vi.stubEnv("TENVO_REWARDS_TEST_SQUARE_SANDBOX_ACCESS_TOKEN", "synthetic-unit-token");
    vi.stubEnv("TENVO_REWARDS_TEST_SQUARE_SANDBOX_MERCHANT_ID", "sandbox-merchant");
    vi.stubEnv("TENVO_REWARDS_TEST_SQUARE_SANDBOX_LOCATION_ID", "sandbox-location");
    vi.clearAllMocks();
    storedEvent = null;
    insertParams = [];
    mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("FROM rewards_test_workspaces") && sql.includes("retired_at IS NOT NULL"))
        return { rows: [], rowCount: 0 };
      if (sql.includes("FROM rewards_test_workspaces") && sql.includes("retired_at IS NULL"))
        return { rows: [workspace], rowCount: 1 };
      if (sql.includes("FROM rewards_test_workspaces") && sql.includes("WHERE key="))
        return { rows: [workspace], rowCount: 1 };
      if (sql.includes("COALESCE(max(id),0)"))
        return { rows: [{ cursor: "42" }], rowCount: 1 };
      if (sql.includes("FROM rewards_test_webhook_events")) return { rows: [], rowCount: 0 };
      throw new Error(`Unexpected query: ${sql}`);
    });
    transactionQuery = vi.fn(async (sql: string, params: unknown[] = []) => {
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM rewards_test_workspaces") && sql.includes("FOR UPDATE"))
        return { rows: [workspace], rowCount: 1 };
      if (sql.includes("INSERT INTO rewards_test_webhook_events")) {
        insertParams = params;
        if (storedEvent) return { rows: [], rowCount: 0 };
        storedEvent = { workspace_id: workspace.id, merchant_id: workspace.merchant_id };
        return { rows: [{ id: "1" }], rowCount: 1 };
      }
      if (sql.includes("FROM rewards_test_webhook_events") && sql.includes("WHERE environment="))
        return { rows: storedEvent ? [storedEvent] : [], rowCount: storedEvent ? 1 : 0 };
      throw new Error(`Unexpected transaction query: ${sql}`);
    });
    mocks.connect.mockResolvedValue({ query: transactionQuery, release: vi.fn() });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("does not accept a duplicate identifier belonging to another workspace", async () => {
    storedEvent = { workspace_id: "other-workspace", merchant_id: "other-merchant" };
    expect(await persistRewardsTestNotification(notification("collision"))).toBe("collision");
  });

  it("fails closed when the configured synthetic binding changes", async () => {
    vi.stubEnv("TENVO_REWARDS_TEST_SQUARE_SANDBOX_MERCHANT_ID", "different-merchant");
    expect(await persistRewardsTestNotification(notification("binding-changed"))).toBe("ignored");
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("accepts only the supported, well-formed Square loyalty notifications", () => {
    const body = Buffer.from(JSON.stringify(notification("event-1")));
    expect(parseRewardsTestNotification(body)?.event_id).toBe("event-1");
    expect(parseRewardsTestNotification(Buffer.from("{"))).toBeNull();
    expect(parseRewardsTestNotification(Buffer.from(JSON.stringify({
      ...notification("event-2"), type: "payment.created",
    })))).toBeNull();
  });

  it("deduplicates a signed event and stores metadata only", async () => {
    const event = notification("duplicate-event");
    expect(await persistRewardsTestNotification(event)).toBe("accepted");
    expect(await persistRewardsTestNotification(event)).toBe("duplicate");
    expect(mocks.connect).toHaveBeenCalledTimes(2);
    expect(insertParams).toEqual([
      workspace.id, "sandbox-merchant", "duplicate-event", "loyalty.event.created",
      "2026-11-19T12:00:00.000Z", "sandbox-account", "account",
    ]);
    expect(JSON.stringify(insertParams)).not.toMatch(/999999|balance|phone/i);
  });

  it("does not route another merchant or loyalty account into the test workspace", async () => {
    expect(await persistRewardsTestNotification({
      ...notification("other-merchant"), merchant_id: "real-restaurant",
    })).toBe("not_rewards");
    expect(await persistRewardsTestNotification(notification("other-account", "real-member-account")))
      .toBe("ignored");
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(mocks.query.mock.calls.every(([sql]) => !String(sql).includes("tenant_square_connections"))).toBe(true);
  });

  it("uses a replayable decimal cursor and emits invalidation-only SSE", async () => {
    expect(parseRewardsTestCursor(undefined, "9")).toBe("9");
    expect(parseRewardsTestCursor("10", "9")).toBe("10");
    expect(parseRewardsTestCursor(undefined, "-1")).toBeNull();
    expect(parseRewardsTestCursor(undefined, "9223372036854775808")).toBeNull();
    await expect(latestRewardsTestCursor(workspace.id)).resolves.toBe("42");

    mocks.query.mockResolvedValueOnce({ rows: [workspace], rowCount: 1 });
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: "43", event_type: "loyalty.event.created",
        event_created_at: new Date("2026-11-19T12:00:00.000Z"), scope: "account",
      }],
      rowCount: 1,
    });
    class FakeResponse extends EventEmitter {
      chunks: string[] = [];
      writableEnded = false;
      status() { return this; }
      set() { return this; }
      flushHeaders() {}
      write(chunk: string) {
        this.chunks.push(chunk);
        if (chunk.includes(`event: ${REWARDS_TEST_EVENT_NAME}`)) queueMicrotask(() => this.emit("close"));
        return true;
      }
      end() { this.writableEnded = true; this.emit("close"); }
    }
    const response = new FakeResponse();
    streamRewardsTestUpdates({ log: { warn: vi.fn() } } as any, response as any, {
      workspaceId: workspace.id, accountId: workspace.account_id!, after: "42",
    });
    await vi.waitFor(() => expect(response.chunks.join("")).toContain(`event: ${REWARDS_TEST_EVENT_NAME}`));
    const stream = response.chunks.join("");
    expect(stream).toContain("id: 43");
    expect(stream).toContain('"cursor":"43"');
    expect(stream).toContain('"scope":"account"');
    expect(stream).not.toMatch(/999999|balance|points/i);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("id>$2::bigint"), [
      workspace.id, "42", workspace.account_id,
    ]);
  });

  it("closes a paired stream when its device is revoked or expired", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [workspace], rowCount: 1 });
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    class FakeResponse extends EventEmitter {
      chunks: string[] = [];
      writableEnded = false;
      status() { return this; }
      set() { return this; }
      flushHeaders() {}
      write(chunk: string) { this.chunks.push(chunk); return true; }
      end() { this.writableEnded = true; this.emit("close"); }
    }
    const response = new FakeResponse();
    streamRewardsTestUpdates({ log: { warn: vi.fn() } } as any, response as any, {
      workspaceId: workspace.id, accountId: workspace.account_id!, after: "0", deviceId: "device-1",
    });
    await vi.waitFor(() => expect(response.writableEnded).toBe(true));
    expect(response.chunks.join("")).not.toContain(REWARDS_TEST_EVENT_NAME);
  });
});
