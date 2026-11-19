// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { RewardsMigrationControl } from "../admin/src/RewardsMigrationControl";

afterEach(() => { vi.unstubAllGlobals(); });
it("requires explicit retirement confirmation and refreshes history after success", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const ws = { id: "synthetic-id", merchantId: "old-merchant", locationId: "old-location", programId: "old-program",
    retiredAt: null as string | null, operationCount: 1, unresolvedCount: 0 };
  const calls: Array<{ path: string; body?: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); calls.push({ path, body: init?.body as string });
    if (path.endsWith("/retire")) { ws.retiredAt = new Date().toISOString(); return new Response(JSON.stringify({ retired: true })); }
    return new Response(JSON.stringify({ workspaces: [ws] }));
  }));
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); const changed = vi.fn();
  try {
    await act(async () => root.render(<RewardsMigrationControl onChanged={changed} />));
    const button = [...container.querySelectorAll("button")].find(b => b.textContent === "Retire synthetic workspace")!;
    expect(button.disabled).toBe(true);
    const input = container.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "RETIRE");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(calls.find(c => c.path.endsWith("/retire"))?.body).toBe('{"confirmed":true}');
    expect(changed).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Workspace retired; history preserved");
    expect(container.textContent).toContain("Retired");
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it("keeps retirement disabled while an outcome needs reconciliation", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ workspaces: [{
    id: "synthetic-id", merchantId: "old-merchant", retiredAt: null, operationCount: 1, unresolvedCount: 1,
  }] }))));
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RewardsMigrationControl onChanged={() => {}} />));
    const input = container.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "RETIRE");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect([...container.querySelectorAll("button")].find(b => b.textContent === "Retire synthetic workspace")!.disabled).toBe(true);
  } finally { await act(async () => root.unmount()); container.remove(); }
});
