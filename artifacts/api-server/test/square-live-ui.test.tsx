// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SquareLoyaltyView } from "../admin/src/SquareLoyaltyView";
import type { SquareState } from "../admin/src/SquarePanel";

type Snapshot = {
  eventCursor: string;
  channelToken: string;
  syncedAt: string;
  customer: { name: string | null; profileStatus: string; phoneLastFour: string };
  account: { balance: number; lifetimePoints: number | null; expiringPointDeadlines: [] };
  program: {
    status: string;
    locationIds: string[];
    selectedLocations: Array<{ id: string; name: string }>;
    accrualRules: [];
    rewardTiers: [];
    promotions: [];
    promotionsStatus: string;
    terminology: null;
    expirationPolicy: null;
  };
  availableRewards: [];
  rewardHistory: [];
  activity: [];
  activityHasMore: boolean;
  purchases: { status: string; orders: [] };
  notes: [];
};

class SyntheticEventSource {
  static instances: SyntheticEventSource[] = [];
  readonly listeners = new Map<string, Set<(event: Event) => void>>();
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;

  constructor(readonly url: string) {
    SyntheticEventSource.instances.push(this);
    queueMicrotask(() => this.onopen?.(new Event("open")));
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (!listener) return;
    const typed = typeof listener === "function" ? listener : (event: Event) => listener.handleEvent(event);
    const set = this.listeners.get(type) ?? new Set();
    set.add(typed);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (!listener) return;
    const typed = typeof listener === "function" ? listener : (event: Event) => listener.handleEvent(event);
    this.listeners.get(type)?.delete(typed);
  }

  close(): void { this.closed = true; }

  sendUpdate(cursor: string, eventType: string): void {
    const event = new MessageEvent("square.loyalty.changed", {
      data: JSON.stringify({ cursor, eventType }),
      lastEventId: cursor,
    });
    for (const listener of this.listeners.get("square.loyalty.changed") ?? []) listener(event);
  }
}

const squareState = {
  merchant: { id: "synthetic-merchant", name: "Synthetic Square seller" },
  webhook: { configured: true, missing: [], notificationUrl: "https://test.example/api/webhooks/square/sandbox",
    status: "receiving", lastReceivedAt: null, lastEventType: null },
} as unknown as SquareState;

function snapshot(balance: number, cursor: string, token: string): Snapshot {
  return {
    eventCursor: cursor,
    channelToken: token,
    syncedAt: "2026-11-19T12:00:00.000Z",
    customer: { name: "Synthetic member", profileStatus: "available", phoneLastFour: "0123" },
    account: { balance, lifetimePoints: balance, expiringPointDeadlines: [] },
    program: {
      status: "available",
      locationIds: ["location-a"],
      selectedLocations: [{ id: "location-a", name: "Synthetic DTSA" }],
      accrualRules: [],
      rewardTiers: [],
      promotions: [],
      promotionsStatus: "available",
      terminology: null,
      expirationPolicy: null,
    },
    availableRewards: [],
    rewardHistory: [],
    activity: [],
    activityHasMore: false,
    purchases: { status: "available", orders: [] },
    notes: [],
  };
}

describe("Square owner loyalty live update UI", () => {
  let root: Root | undefined;
  let container: HTMLDivElement;
  let squareBalance = 420;
  let fetchCount = 0;

  beforeEach(() => {
    SyntheticEventSource.instances = [];
    squareBalance = 420;
    fetchCount = 0;
    vi.stubGlobal("EventSource", SyntheticEventSource);
    vi.stubGlobal("fetch", vi.fn(async () => {
      fetchCount += 1;
      const response = snapshot(squareBalance, String(fetchCount - 1), `synthetic-channel-${fetchCount}`);
      return new Response(JSON.stringify(response), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }));
    container = document.createElement("div");
    document.body.append(container);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount());
      root = undefined;
    }
    container.remove();
    vi.unstubAllGlobals();
  });

  it("re-reads Square after synthetic earn and redemption notifications and visibly shows its balance", async () => {
    root = createRoot(container);
    await act(async () => {
      root?.render(<SquareLoyaltyView env="sandbox" state={squareState} />);
    });

    const input = container.querySelector("#sq-customer-phone") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, "5555550123");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => { await Promise.resolve(); });

    expect(container.querySelector('[data-testid="text-square-loyalty-balance"]')?.textContent).toBe("420");
    expect(SyntheticEventSource.instances.length).toBeGreaterThan(0);
    const firstStream = SyntheticEventSource.instances.at(-1)!;

    // Square's mock balance changes first; the webhook only tells the UI to fetch that source of truth.
    squareBalance = 445;
    await act(async () => {
      firstStream.sendUpdate("1", "loyalty.event.created");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('[data-testid="text-square-loyalty-balance"]')?.textContent).toBe("445");

    const redemptionStream = SyntheticEventSource.instances.at(-1)!;
    squareBalance = 345;
    await act(async () => {
      redemptionStream.sendUpdate("2", "loyalty.event.created");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('[data-testid="text-square-loyalty-balance"]')?.textContent).toBe("345");
    expect(fetchCount).toBe(3);
  });
});
