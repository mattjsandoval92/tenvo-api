/* Shared data helpers for the v2 Bars and Today pages (Cold Beer Tracker). */
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";

export type Bar = {
  id: string; name: string; city: string; address: string; lat: number | null; lng: number | null;
  verification: "unverified" | "verified" | "disputed"; source_key: string;
  temperature: number | null; unit: "C" | "F" | null; measured_at: string | null; source: string | null;
  readings: number; partner: boolean;
};
export type Reading = { id: string; temperature: number; unit: "C" | "F" | null; measured_at: string | null; source: string };

/** Readings are stored as given. Cold Beer's are Fahrenheit; a reading with no unit is treated as Fahrenheit, like the app. */
export const toF = (t: number | null | undefined, unit: string | null | undefined) =>
  t === null || t === undefined ? null : Math.round(unit === "C" ? (t * 9) / 5 + 32 : t);
export const barF = (b: Pick<Bar, "temperature" | "unit">) => toF(b.temperature, b.unit);

export const RECHECK_DAYS = 60;
export const needsRecheck = (b: Bar) => !b.measured_at || Date.now() - new Date(b.measured_at).getTime() > RECHECK_DAYS * 864e5;

export function when(iso: string | null | undefined) {
  if (!iso) return "No date";
  const d = new Date(iso), days = Math.floor((Date.now() - d.getTime()) / 864e5);
  if (days < 1 && d.toDateString() === new Date().toDateString()) return "Today";
  if (days < 2) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
}
export const fullDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "Date not recorded");

export const errorText = (e: unknown) => (e as { message?: string })?.message ?? "Something went wrong. Try again.";

export function useBars() {
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    setError("");
    return api<{ bars: Bar[] }>("/api/cbt/admin/bars/summary").then((d) => setBars(d.bars)).catch((e) => setError(errorText(e)));
  }, []);
  useEffect(() => { load(); }, [load]);
  return { bars, error, reload: load };
}

export function usePhone() {
  const q = "(max-width: 899px)";
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => { const m = window.matchMedia(q); const on = () => setPhone(m.matches); m.addEventListener("change", on); return () => m.removeEventListener("change", on); }, []);
  return phone;
}

/** A reading entered in the dashboard. The source key only has to be unique, so a random one is fine. */
export const newReading = (barId: string, temperature: number, measuredAt: Date) => ({
  barId, sourceKey: `dashboard:${crypto.randomUUID()}`, source: "Owner dashboard", temperature, unit: "F" as const, measuredAt: measuredAt.toISOString(),
});
