// Imported Cold Beer readings carry only the day the tracker site was copied, never when the beer was measured.
import { describe, expect, it } from "vitest";
import { fullDate, importedOn, needsRecheck, stale, undated, when } from "../admin/src/ui2/coldbeer-data";

const src = "https://www.coldbeertracker.com/ (public listing, observed 2026-11-04)";
const bar = (measured_at: string | null) => ({ id: "b", name: "Bar", city: "", address: "", lat: null, lng: null, verification: "unverified" as const, source_key: "k", temperature: 30, unit: "F" as const, measured_at, source: src, readings: 1, partner: false });

describe("undated imported readings", () => {
  it("reads the import day from the source note", () => {
    expect(importedOn(src)?.toDateString()).toBe(new Date(2026, 10, 4).toDateString());
    expect(importedOn("Owner dashboard")).toBeNull();
  });
  it("says imported, never a measured date", () => {
    expect(when(null, src)).toMatch(/^Imported Nov 4/);
    expect(when(null, "Owner dashboard")).toBe("No date");
    expect(fullDate(null, src)).toMatch(/^Imported Nov 4, 2026, date measured unknown$/);
  });
  it("counts undated and old readings separately", () => {
    const old = new Date(Date.now() - 90 * 864e5).toISOString();
    const fresh = new Date().toISOString();
    expect([undated(bar(null)), stale(bar(null)), needsRecheck(bar(null))]).toEqual([true, false, true]);
    expect([undated(bar(old)), stale(bar(old)), needsRecheck(bar(old))]).toEqual([false, true, true]);
    expect(needsRecheck(bar(fresh))).toBe(false);
  });
});
