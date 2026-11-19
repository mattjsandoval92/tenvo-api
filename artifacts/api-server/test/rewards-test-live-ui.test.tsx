// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RewardsTestPanel } from "../admin/src/RewardsTestPanel";
import type { RewardsTestSnapshot } from "../src/shared/rewards-test";

class TestEventSource {
  static instances: TestEventSource[] = [];
  listeners = new Map<string, EventListener>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) { TestEventSource.instances.push(this); }
  addEventListener(name: string, listener: EventListener) { this.listeners.set(name, listener); }
  removeEventListener(name: string) { this.listeners.delete(name); }
  close() { this.closed = true; }
  change() {
    this.listeners.get("rewards-test.loyalty.changed")?.(new MessageEvent("rewards-test.loyalty.changed", {
      data: JSON.stringify({ cursor: "1", eventType: "loyalty.event.created", scope: "account" }),
    }));
  }
}

describe("Rewards-test dashboard event and fallback refresh", () => {
  let root: Root;
  let container: HTMLDivElement;
  let snapshot: RewardsTestSnapshot;
  let requests: string[];
  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    sessionStorage.clear();
    TestEventSource.instances = [];
    requests = [];
    snapshot = {
      enabled: true, configured: true, storageReady: true, ready: true, setupNeeded: [], eventCursor: "0",
      workspace: { id: "synthetic-workspace", label: "Synthetic rewards tester", environment: "sandbox",
        merchantId: "synthetic-merchant", locationId: "synthetic-location", programId: "synthetic-program" },
      points: { available: 26, lifetime: 95, customerLabel: "Synthetic rewards tester" },
      tiers: [], activity: [], operations: [], devices: [],
    };
    vi.stubGlobal("EventSource", TestEventSource);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/migration")) return new Response(JSON.stringify({ workspaces: [] }), { status: 200 });
      requests.push(String(input));
      return new Response(JSON.stringify(snapshot), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("refreshes from Square on an event and reconnects from the new cursor", async () => {
    await act(async () => root.render(<RewardsTestPanel />));
    expect(container.querySelector('[data-testid="text-points-available"]')?.textContent).toBe("26");
    const stream = TestEventSource.instances[0];
    expect(stream.url).toBe("/api/admin/rewards-test/events?after=0");
    snapshot = { ...snapshot, eventCursor: "1", points: { available: 38, lifetime: 107, customerLabel: "Synthetic rewards tester" } };
    await act(async () => {
      stream.change();
      stream.change();
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(requests).toHaveLength(2);
    expect(container.querySelector('[data-testid="text-points-available"]')?.textContent).toBe("38");
    expect(stream.closed).toBe(true);
    expect(TestEventSource.instances.at(-1)?.url).toBe("/api/admin/rewards-test/events?after=1");
  });

  it("keeps polling and foreground refresh when the stream is unavailable", async () => {
    await act(async () => root.render(<RewardsTestPanel />));
    snapshot = { ...snapshot, points: { available: 37, lifetime: 107, customerLabel: "Synthetic rewards tester" } };
    await act(async () => {
      TestEventSource.instances[0].onerror?.();
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(container.querySelector('[data-testid="text-points-available"]')?.textContent).toBe("37");
    expect(container.querySelector('[data-testid="rewards-test-live-status"]')?.textContent).toContain("automatic");
    const before = requests.length;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(requests.length).toBe(before + 1);
    expect(requests.every(url => url === "/api/admin/rewards-test")).toBe(true);
  });
});
