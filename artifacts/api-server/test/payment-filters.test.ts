import { describe, expect, it } from "vitest";
import { paymentQuery, readPaymentFilters, restorePaymentFilters, savePaymentFilters } from "../admin/src/payment-filters";

describe("owner's exact visible payment selection", () => {
  it("sends October 1–31 with Refunded instead of a default date range", () => {
    const form = new FormData();
    form.set("from", "2026-10-01"); form.set("to", "2026-10-31"); form.set("status", "refunded");
    const filters = readPaymentFilters(form);
    expect(filters).toEqual({ from: "2026-10-01", to: "2026-10-31", status: "refunded" });
    expect(paymentQuery(filters)).toBe("/api/admin/payments?from=2026-10-01&to=2026-10-31&status=refunded");
  });
  it("does not apply a cleared or reversed date", () => {
    const form = new FormData();
    form.set("from", ""); form.set("to", "2026-10-31"); form.set("status", "all");
    expect(readPaymentFilters(form)).toBeNull();
    form.set("from", "2026-11-01");
    expect(readPaymentFilters(form)).toBeNull();
  });
  it("uses server defaults only for an explicitly initial request", () => {
    expect(paymentQuery(null)).toBe("/api/admin/payments");
  });
  it("restores the exact selection on panel remount/reload, isolated by staff and tenant", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    const selected = { from: "2026-10-01", to: "2026-10-31", status: "refunded" as const };
    savePaymentFilters("owner-one:tenant-one", selected, storage);
    expect(restorePaymentFilters("owner-one:tenant-one", storage)).toEqual(selected);
    expect(paymentQuery(restorePaymentFilters("owner-one:tenant-one", storage))).toBe("/api/admin/payments?from=2026-10-01&to=2026-10-31&status=refunded");
    expect(restorePaymentFilters("owner-two:tenant-one", storage)).toBeNull();
    expect(restorePaymentFilters("owner-one:tenant-two", storage)).toBeNull();
  });
  it("ignores invalid saved preferences and tolerates disabled storage", () => {
    expect(restorePaymentFilters("owner:tenant", { getItem: () => '{"from":"bad","to":"bad","status":"all"}' })).toBeNull();
    expect(restorePaymentFilters("owner:tenant", { getItem: () => { throw Error("Blocked"); } })).toBeNull();
    expect(() => savePaymentFilters("owner:tenant", { from: "2026-10-01", to: "2026-10-31", status: "refunded" }, { setItem: () => { throw Error("Blocked"); } })).not.toThrow();
  });
});
