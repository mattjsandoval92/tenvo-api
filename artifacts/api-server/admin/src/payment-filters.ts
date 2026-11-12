import type { PaymentStatus } from "../../src/shared/owner-payments";

export type PaymentFilters = { from: string; to: string; status: PaymentStatus | "all" };
export const PAYMENT_STATUSES = ["all", "paid", "pending", "failed", "refunded", "partially_refunded", "draft", "void"] as const;
export const PAYMENT_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Snapshot the visible form, not a potentially older render's state. */
export function readPaymentFilters(form: FormData): PaymentFilters | null {
  const from = form.get("from"), to = form.get("to"), status = form.get("status");
  if (typeof from !== "string" || typeof to !== "string" || typeof status !== "string"
    || !PAYMENT_DATE.test(from) || !PAYMENT_DATE.test(to) || from > to
    || !(PAYMENT_STATUSES as readonly string[]).includes(status)) return null;
  return { from, to, status: status as PaymentFilters["status"] };
}

export function paymentQuery(filters: PaymentFilters | null) {
  return "/api/admin/payments" + (filters ? `?${new URLSearchParams(filters)}` : "");
}

const storageKey = (scope: string) => `tenvo:owner-payments:filters:${scope}`;

/** Per-tab preferences only; never store invoices, amounts or provider data. */
export function restorePaymentFilters(scope: string, storage?: Pick<Storage, "getItem">): PaymentFilters | null {
  try {
    const raw = (storage ?? globalThis.sessionStorage).getItem(storageKey(scope));
    if (!raw) return null;
    const value = JSON.parse(raw);
    const form = new FormData();
    for (const key of ["from", "to", "status"] as const) {
      if (typeof value?.[key] !== "string") return null;
      form.set(key, value[key]);
    }
    return readPaymentFilters(form);
  } catch { return null; } // Disabled preference storage must not break the dashboard.
}

export function savePaymentFilters(scope: string, filters: PaymentFilters, storage?: Pick<Storage, "setItem">) {
  try {
    (storage ?? globalThis.sessionStorage).setItem(storageKey(scope), JSON.stringify({ from: filters.from, to: filters.to, status: filters.status }));
  } catch { /* Filtering still works when preference storage is unavailable. */ }
}
