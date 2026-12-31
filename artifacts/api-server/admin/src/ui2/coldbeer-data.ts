/* Shared data helpers for the v2 Bars and Today pages (Cold Beer Tracker). */
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { errorText } from "./index";

export type Bar = {
  id: string; name: string; city: string; address: string; lat: number | null; lng: number | null;
  verification: "unverified" | "verified" | "disputed"; source_key: string;
  temperature: number | null; unit: "C" | "F" | null; measured_at: string | null; source: string | null;
  readings: number; partner: boolean; created_at?: string | null;
};

// "New" badge: bars added in the last 30 days that the owner hasn't opened yet on this browser.
const SEEN_KEY = "tenvo:bars-seen:v1", NEW_DAYS = 30;
const readSeen = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]")); } catch { return new Set(); } };
export const isNewBar = (b: Bar, seen: Set<string>) => !!b.created_at && Date.now() - Date.parse(b.created_at) < NEW_DAYS * 864e5 && !seen.has(b.id);
export function useSeenBars() {
  const [seen, setSeen] = useState(readSeen);
  const mark = useCallback((ids: string[]) => setSeen((prev) => {
    const next = new Set(prev); ids.forEach((id) => next.add(id));
    try { localStorage.setItem(SEEN_KEY, JSON.stringify([...next].slice(-5000))); } catch { /* private mode: badge just clears for this visit */ }
    return next;
  }), []);
  return { seen, mark };
}
export type Reading = { id: string; temperature: number; unit: "C" | "F" | null; measured_at: string | null; source: string };

/** Readings are stored as given. Cold Beer's are Fahrenheit; a reading with no unit is treated as Fahrenheit, like the app. */
export const toF = (t: number | null | undefined, unit: string | null | undefined) =>
  t === null || t === undefined ? null : Math.round(unit === "C" ? (t * 9) / 5 + 32 : t);
export const barF = (b: Pick<Bar, "temperature" | "unit">) => toF(b.temperature, b.unit);

export const RECHECK_DAYS = 60;
/** No measured date: imported readings only say when the tracker site was copied, not when the beer was measured. */
export const undated = (b: Pick<Bar, "measured_at">) => !b.measured_at;
/** Has a measured date older than RECHECK_DAYS. */
export const stale = (b: Pick<Bar, "measured_at">) => !!b.measured_at && Date.now() - new Date(b.measured_at).getTime() > RECHECK_DAYS * 864e5;
/** Wants a fresh reading: dated but old, or never dated. */
export const needsRecheck = (b: Bar) => undated(b) || stale(b);

/** The day an imported reading was copied from the public tracker, from its source note ("observed 2026-11-04"). */
export function importedOn(source: string | null | undefined): Date | null {
  const m = /observed (\d{4})-(\d{2})-(\d{2})/.exec(source ?? "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
const shortDay = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });

/** How fresh a reading is, in a few words. Undated imports say when they were imported instead. */
export function when(iso: string | null | undefined, source?: string | null) {
  if (!iso) { const d = importedOn(source); return d ? `Imported ${shortDay(d)}` : "No date"; }
  const d = new Date(iso), days = Math.floor((Date.now() - d.getTime()) / 864e5);
  if (days < 1 && d.toDateString() === new Date().toDateString()) return "Today";
  if (days < 2) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
}
export const fullDate = (iso: string | null, source?: string | null) => {
  if (iso) return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const d = importedOn(source);
  return d ? `Imported ${d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}, date measured unknown` : "Date not recorded";
};

export { errorText };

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
