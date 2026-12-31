// Bars spreadsheet upload for the Cold Beer directory.
//
// The owner uploads a CSV exported from Excel, Numbers or Google Sheets in whatever shape it has.
// This module reads it, guesses which column is which, cleans every value into the shape cbt_bars and
// cbt_readings expect, matches rows to bars already in the directory, and returns a plan. The preview
// endpoint shows the plan; the import endpoint rebuilds the same plan inside one transaction and
// applies it, so nothing the browser sends can skip the checks.
//
// Re-uploading the same file changes nothing: bars are matched by name and city, and a reading that is
// already recorded (same bar, same temperature, same day) is never added twice.
import { createHash } from "node:crypto";
import { z } from "zod";
import { pool, type PoolClient } from "@workspace/db";
import { audit, authorize, fail, owner, transaction, type Actor } from "./core";
import { geocodeAddresses, pinKey, type Geocoder, type Pin } from "./geocode";

export const MAX_ROWS = 2000;
export const MAX_BYTES = 2 * 1024 * 1024;

export const FIELDS = ["name", "city", "address", "state", "zip", "lat", "lng", "coords", "temperature", "unit", "date", "verification", "ignore"] as const;
export type Field = (typeof FIELDS)[number];
export const FIELD_LABELS: Record<Field, string> = {
  name: "Bar name", city: "City", address: "Address", state: "State", zip: "ZIP code", lat: "Latitude", lng: "Longitude",
  coords: "Map link or coordinates", temperature: "Temperature", unit: "Unit (F or C)", date: "Date measured",
  verification: "Verified", ignore: "Don't import",
};

// ---------------------------------------------------------------------------------------------
// Reading the file

/** RFC 4180 CSV with the separator guessed from the first line (comma, semicolon or tab). */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const sep = [",", ";", "\t"].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ",");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"' && cell.trim() === "") { quoted = true; cell = ""; }
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const headerKey = (h: string) => h.normalize("NFKD").toLowerCase().replace(/°/g, "deg").replace(/[^a-z0-9]+/g, "");
const SYNONYMS: Array<[Field, string[]]> = [
  ["name", ["name", "bar", "barname", "venue", "venuename", "business", "businessname", "establishment", "place", "spot", "pub", "brewery", "locationname", "bars", "nameofbar"]],
  ["city", ["city", "town", "area", "neighborhood", "neighbourhood", "municipality", "citytown"]],
  ["address", ["address", "street", "streetaddress", "address1", "addressline1", "fulladdress", "addr", "locationaddress", "location"]],
  ["state", ["state", "st", "province", "region"]],
  ["zip", ["zip", "zipcode", "postalcode", "postcode", "postal"]],
  ["lat", ["lat", "latitude"]],
  ["lng", ["lng", "lon", "long", "longitude"]],
  ["coords", ["coordinates", "coords", "latlng", "latlong", "latlon", "gps", "googlemaps", "googlemapslink", "mapslink", "maplink", "maps", "map", "mapurl", "googlemapsurl"]],
  ["temperature", ["temp", "temperature", "reading", "rating", "score", "degrees", "beertemp", "beertemperature", "temperaturef", "tempf", "tempdegf", "temperaturedegf", "degf", "f", "temperaturec", "tempc", "degc", "howcold", "coldness"]],
  ["unit", ["unit", "units", "scale", "tempunit", "fc"]],
  ["date", ["date", "measured", "measuredat", "measuredon", "datemeasured", "visited", "visitdate", "datevisited", "dateofvisit", "lastvisit", "tested", "testdate", "datetested", "recorded", "daterecorded", "when", "day", "checked", "datechecked", "timestamp"]],
  ["verification", ["verified", "verification", "confirmed", "status", "isverified"]],
];
const SYNONYM_INDEX = new Map(SYNONYMS.flatMap(([field, words]) => words.map((w) => [w, field] as const)));

/** Picks a field for each header. Exact matches first, then headers that contain a known word. */
export function guessMapping(headers: string[], sample: string[][] = []): Field[] {
  const taken = new Set<Field>();
  const out: Field[] = headers.map(() => "ignore");
  const claim = (i: number, f: Field) => { if (out[i] === "ignore" && !taken.has(f)) { out[i] = f; taken.add(f); } };
  headers.forEach((h, i) => { const f = SYNONYM_INDEX.get(headerKey(h)); if (f) claim(i, f); });
  headers.forEach((h, i) => {
    const k = headerKey(h);
    if (!k) return;
    for (const [field, words] of SYNONYMS) if (words.some((w) => w.length >= 4 && k.includes(w))) { claim(i, field); break; }
  });
  // No header looked like a temperature: take the column whose values do ("34°", "31 F").
  if (!taken.has("temperature")) {
    headers.forEach((_, i) => {
      const vals = sample.map((r) => (r[i] ?? "").trim()).filter(Boolean);
      if (vals.length && vals.filter((v) => /^-?\d{1,2}(\.\d+)?\s*(°|deg|degrees)?\s*[FC]?$/i.test(v)).length / vals.length >= 0.8
        && vals.some((v) => /°|deg|[FC]$/i.test(v))) claim(i, "temperature");
    });
  }
  // "Location" means the address unless nothing else names the bar.
  if (!taken.has("name")) { const i = headers.findIndex((h) => headerKey(h) === "location"); if (i >= 0) { out[i] = "name"; taken.delete("address"); taken.add("name"); } }
  return out;
}

/** The header row is the first of the top five rows that names at least two known columns; title rows above it are skipped. */
export function findHeader(rows: string[][]): number {
  for (let i = 0; i < Math.min(5, rows.length); i++)
    if (guessMapping(rows[i]).filter((f) => f !== "ignore").length >= 2) return i;
  return 0;
}

// ---------------------------------------------------------------------------------------------
// Cleaning single values

const SMALL = new Set(["a", "an", "and", "at", "by", "for", "in", "of", "on", "or", "the", "to"]);
/** Fixes ALL CAPS or all-lowercase text. Mixed case is left exactly as typed. */
export function fixCase(s: string): string {
  if (!/[a-z]/i.test(s) || (s !== s.toUpperCase() && s !== s.toLowerCase())) return s;
  return s.toLowerCase().split(" ").map((w, i) => {
    if (i > 0 && SMALL.has(w)) return w;
    return w.replace(/(^|[-/(])([a-z])/g, (_, p, c) => p + c.toUpperCase()).replace(/^(o|mc|d)'([a-z])/i, (_, p, c) => `${p}'${c.toUpperCase()}`);
  }).join(" ");
}
export const tidy = (s: string | undefined) => (s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/\s+/g, " ").trim().replace(/^["'“”]+|["'“”]+$/g, "").trim();
/** How two bars are compared: case, accents, punctuation, "&"/"and" and a leading "The" don't count. */
export const matchKey = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/&/g, " and ").replace(/['’`".]/g, "").replace(/[^a-z0-9]+/g, " ").trim().replace(/^the /, "");
const slug = (s: string) => matchKey(s).replace(/ /g, "-");

const STATES = /\b(CA|Calif\.?|California|AZ|Arizona|NV|Nevada|OR|Oregon|WA|Washington|TX|Texas)\b/i;
/** "Long Beach, CA 90802" → city "Long Beach", state "CA", zip "90802". */
export function splitCity(raw: string): { city: string; state: string; zip: string } {
  let s = tidy(raw), zip = "", state = "";
  const z = /\b(\d{5})(-\d{4})?\s*$/.exec(s); if (z) { zip = z[1]; s = s.slice(0, z.index).trim(); }
  const st = new RegExp(`[,\\s]+${STATES.source}\\.?\\s*$`, "i").exec(s); if (st) { state = st[1]; s = s.slice(0, st.index).trim(); }
  return { city: s.replace(/,$/, "").trim(), state, zip };
}
/** The city inside a full address ("123 Main St, Long Beach, CA 90802"), when the sheet has no city column. */
export function cityFromAddress(address: string): string {
  const m = new RegExp(`,\\s*([A-Za-z][A-Za-z .'-]+?)\\s*,?\\s*${STATES.source}\\b`, "i").exec(address);
  return m ? m[1].trim() : "";
}

export type Temp = { value: number; unit: "F" | "C" | null; note?: string };
/** "34", "34°", "34.5 °F", "1.5C", "33-34" (averaged). Returns null when there is no number. */
export function parseTemp(raw: string): Temp | null {
  const s = tidy(raw).replace(/,/g, ".");
  const range = /^(-?\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(-?\d+(?:\.\d+)?)\s*(?:°|deg(?:rees)?)?\s*([FC])?/i.exec(s);
  if (range) {
    const a = Number(range[1]), b = Number(range[2]);
    return { value: Math.round(((a + b) / 2) * 10) / 10, unit: (range[3]?.toUpperCase() as "F" | "C") ?? null, note: `range ${a}–${b} averaged` };
  }
  const m = /(-?\d+(?:\.\d+)?)\s*(?:°|º|deg(?:rees)?|degs)?\s*(fahrenheit|celsius|[FC])?\b/i.exec(s);
  if (!m) return null;
  const u = m[2]?.[0]?.toUpperCase() as "F" | "C" | undefined;
  return { value: Number(m[1]), unit: u ?? null };
}
export function parseUnit(raw: string): "F" | "C" | null {
  const s = tidy(raw).toLowerCase().replace(/[°º]/g, "");
  return /^(f|fahrenheit|degf)$/.test(s) ? "F" : /^(c|celsius|centigrade|degc)$/.test(s) ? "C" : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Wall-clock time in Los Angeles to a UTC instant (Cold Beer's bars are in Southern California). */
export function laToUtc(y: number, mo: number, d: number, h = 12, mi = 0): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })
    .formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const shown = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute));
  return new Date(guess + (guess - shown));
}
const valid = (y: number, mo: number, d: number) => mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
const year = (y: number) => (y < 100 ? 2000 + y : y);
/**
 * Reads the dates spreadsheets produce: 2026-12-03, 12/3/2026, 12/3/26, 3/12/2026 when the day is over 12,
 * Dec 3 2026, 3 December 2026, Dec 3 (this year), Excel serial numbers, with an optional time.
 * A date with no time is stored as noon in Los Angeles, so it shows the same day everywhere.
 */
export function parseDate(raw: string, now = new Date()): { at: Date; note?: string } | null {
  const s = tidy(raw).replace(/(\d)(st|nd|rd|th)\b/gi, "$1");
  if (!s) return null;
  let y = 0, mo = 0, d = 0, h = 12, mi = 0, note: string | undefined;
  const time = /(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?/i.exec(s);
  if (time) {
    h = Number(time[1]) % (time[3] ? 12 : 24) + (time[3] && /p/i.test(time[3]) ? 12 : 0); mi = Number(time[2]);
  }
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?/.exec(s);
  if (iso && iso[6]) { const at = new Date(s.replace(" ", "T")); return Number.isNaN(at.getTime()) ? null : { at }; }
  let m: RegExpExecArray | null;
  if (iso) { y = Number(iso[1]); mo = Number(iso[2]); d = Number(iso[3]); if (iso[4]) { h = Number(iso[4]); mi = Number(iso[5]); } }
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/.exec(s))) {
    const a = Number(m[1]), b = Number(m[2]); y = year(Number(m[3]));
    if (a > 12 && b <= 12) { d = a; mo = b; note = "read as day/month"; } else { mo = a; d = b; }
  } else if ((m = /^([a-z]{3,9})\.?\s+(\d{1,2}),?(?:\s+(\d{4}))?/i.exec(s)) && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) {
    mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1; d = Number(m[2]); y = m[3] ? Number(m[3]) : 0;
  } else if ((m = /^(\d{1,2})\s+([a-z]{3,9})\.?,?(?:\s+(\d{4}))?/i.exec(s)) && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) {
    d = Number(m[1]); mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1; y = m[3] ? Number(m[3]) : 0;
  } else if (/^\d{5}(\.\d+)?$/.test(s) && Number(s) > 30000 && Number(s) < 80000) {
    const at = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 864e5);
    y = at.getUTCFullYear(); mo = at.getUTCMonth() + 1; d = at.getUTCDate(); note = "converted from a spreadsheet date number";
  } else return null;
  if (!y) {
    y = now.getUTCFullYear();
    if (laToUtc(y, mo, d) > now) y--;
    note = `no year given, read as ${y}`;
  }
  if (!valid(y, mo, d) || h > 23 || mi > 59) return null;
  return { at: laToUtc(y, mo, d, h, mi), note };
}

/** A pair of coordinates from two columns, or from one "33.9, -118.1" cell or Google/Apple Maps link. */
export function parseCoords(lat: string, lng: string, combined: string): { lat: number; lng: number; note?: string } | { error: string } | null {
  let a: number | null = null, b: number | null = null;
  const num = (s: string) => { const t = tidy(s); return t === "" || Number.isNaN(Number(t)) ? null : Number(t); };
  if (tidy(lat) || tidy(lng)) { a = num(lat); b = num(lng); if (a === null || b === null) return { error: "Latitude and longitude need to be numbers, both filled in" }; }
  else if (tidy(combined)) {
    const c = tidy(combined);
    const m = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(c) ?? /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(c)
      ?? /[?&](?:q|ll|query|sll|daddr)=(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/i.exec(c) ?? /^(-?\d+\.\d+)\s*[,;\s]\s*(-?\d+\.\d+)$/.exec(c);
    if (!m) return /^https?:/i.test(c) ? { error: "This map link has no coordinates in it (short links like maps.app.goo.gl don't)" } : { error: "Couldn't read these coordinates" };
    a = Number(m[1]); b = Number(m[2]);
  } else return null;
  let note: string | undefined;
  if ((Math.abs(a) > 90 && Math.abs(b) <= 90) || (a < -60 && b > 0 && b < 60)) { [a, b] = [b, a]; note = "latitude and longitude were swapped"; }
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return { error: "These coordinates are outside the map" };
  return { lat: a, lng: b, note };
}
export function parseVerified(raw: string): "verified" | "unverified" | "disputed" | null {
  const s = tidy(raw).toLowerCase();
  if (!s) return null;
  if (/^(y|yes|true|1|x|✓|✔|verified|confirmed|checked|done)$/.test(s)) return "verified";
  if (/^(disputed|dispute|contested|wrong)$/.test(s)) return "disputed";
  if (/^(n|no|false|0|unverified|not verified|pending|unconfirmed)$/.test(s)) return "unverified";
  return null;
}

// ---------------------------------------------------------------------------------------------
// Turning the file into a plan

export type Existing = { id: string; name: string; city: string; address: string; lat: number | null; lng: number | null; verification: string; source_key: string };
export type ExistingReading = { bar_id: string; temperature: number; unit: string | null; measured_at: Date | string | null };
export type RowStatus = "new" | "update" | "reading" | "unchanged" | "error";
export type PlannedRow = {
  line: number; status: RowStatus;
  bar: { name: string; city: string; address: string; lat: number | null; lng: number | null; verification: "verified" | "unverified" | "disputed" | null };
  match: { id: string; name: string; city: string } | null;
  /** Not an exact name + city match, but probably the same place as an existing bar. */
  likely?: { id: string; name: string; city: string; reason: string; separate: boolean; inFile: string };
  reading: { temperature: number; unit: "F" | "C"; measuredAt: string | null; status: "new" | "duplicate" } | null;
  changes: string[]; fixes: string[]; warnings: string[]; errors: string[];
};
export type Plan = {
  headers: string[]; headerRow: number; mapping: Field[]; rows: PlannedRow[];
  summary: { rows: number; newBars: number; updatedBars: number; unchangedBars: number; newReadings: number; duplicateReadings: number; errors: number; fixed: number; notOnMap: number; pinned: number; likelyDuplicates: number };
};
export const planOptions = z.object({
  mapping: z.array(z.enum(FIELDS)).max(200).optional(),
  /** File lines the owner says are NOT the likely-duplicate bar we suggested. */
  separate: z.array(z.number().int().positive()).max(MAX_ROWS).optional(),
  defaultUnit: z.enum(["F", "C"]).default("F"),
}).strict();
export type PlanOptions = z.infer<typeof planOptions>;

const dayKey = (d: Date | string | null) => (d ? laDay(new Date(d)) : "undated");
const laDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(d);
const toF = (t: number, u: string | null) => (u === "C" ? (t * 9) / 5 + 32 : t);
const sameTemp = (a: number, au: string | null, b: number, bu: string | null) => Math.abs(toF(a, au) - toF(b, bu)) < 0.05;

// ---------------------------------------------------------------------------------------------
// Likely duplicates: the same bar written a little differently ("Capri Bar & Grill" / "Capri Bar").

const FILLER = new Set(["the", "and", "bar", "bars", "grill", "pub", "tavern", "sports", "kitchen", "co", "company", "inn", "original", "irish", "famous", "deli",
  "lounge", "saloon", "cocktails", "cocktail", "cantina", "restaurant", "brewing", "brewery", "brew", "beer", "room", "club", "baja", "house", "taproom", "tap", "s"]);
const core = (name: string) => new Set(matchKey(name).split(" ").filter((w) => w && !FILLER.has(w)));
const sameCity = (a: string, b: string) => { const x = matchKey(a), y = matchKey(b); return !!x && !!y && (x === y || x.startsWith(y + " ") || y.startsWith(x + " ")); };
const subset = (a: Set<string>, b: Set<string>) => a.size > 0 && [...a].every((w) => b.has(w));
const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(h));
};
/** "2235 ball rd" → "2235 ball": street number and the first word of the street. */
const streetText = (address: string) => ` ${matchKey(address)} `.replace(/ (?:[nsew]|north|south|east|west) /g, " ");
const streetKey = (address: string) => { const m = streetText(address).match(/ (\d{2,6}) ([a-z]{3,})/); return m ? ` ${m[1]} ${m[2]} ` : ""; };

export function findLikely(name: string, city: string, address: string, pin: { lat: number; lng: number } | null, existing: Existing[]) {
  const mine = core(name), street = streetKey(address);
  const hits: Array<{ bar: Existing; reason: string; score: number }> = [];
  for (const b of existing) {
    const theirs = core(b.name), cityOk = sameCity(city, b.city);
    const similar = subset(mine, theirs) || subset(theirs, mine);
    const overlap = [...mine].some((w) => theirs.has(w));
    const sameStreet = !!street && streetText(b.address).includes(street);
    const near = pin && b.lat !== null && b.lng !== null ? metres(pin, { lat: b.lat, lng: b.lng }) : Infinity;
    if (cityOk && similar) hits.push({ bar: b, reason: sameStreet || near < 150 ? "similar name at the same address" : "similar name in the same city", score: sameStreet || near < 150 ? 3 : 2 });
    else if (sameStreet && (cityOk || near < 150) && overlap) hits.push({ bar: b, reason: "same street address", score: 2 });
    else if (near < 60 && overlap) hits.push({ bar: b, reason: "same spot on the map", score: 1 });
  }
  if (!hits.length) return null;
  const best = Math.max(...hits.map((h) => h.score)), top = hits.filter((h) => h.score === best);
  return top.length === 1 ? top[0] : { ambiguous: top.map((h) => h.bar) };
}

export function buildPlan(csv: string, opts: PlanOptions, existing: Existing[], readings: ExistingReading[], now = new Date(), pins?: Map<string, Pin | null>): Plan {
  if (Buffer.byteLength(csv, "utf8") > MAX_BYTES) fail(413, "This file is over 2 MB. Split it into smaller files.");
  const all = parseCsv(csv);
  if (!all.length) fail(400, "This file is empty.");
  const headerRow = findHeader(all);
  const headers = all[headerRow].map((h, i) => tidy(h) || `Column ${i + 1}`);
  const body = all.slice(headerRow + 1);
  if (!body.length) fail(400, "This file has a header row but no bars under it.");
  if (body.length > MAX_ROWS) fail(413, `This file has ${body.length} rows. Upload ${MAX_ROWS} or fewer at a time.`);
  const mapping = opts.mapping && opts.mapping.length === headers.length ? opts.mapping : guessMapping(headers, body.slice(0, 50));
  const col = (f: Field) => mapping.indexOf(f);
  if (col("name") < 0) fail(400, "Pick which column has the bar names.");
  const unitFromHeader: "F" | "C" | null = col("temperature") >= 0 ? (/(\(|\s|^)c(\)|$)|celsius|°c|degc/i.test(headers[col("temperature")]) ? "C" : /(\(|\s|^)f(\)|$)|fahrenheit|°f|degf/i.test(headers[col("temperature")]) ? "F" : null) : null;

  const byKey = new Map<string, Existing[]>(), byName = new Map<string, Existing[]>();
  for (const b of existing) {
    const k = `${matchKey(b.name)}|${matchKey(b.city)}`; byKey.set(k, [...(byKey.get(k) ?? []), b]);
    byName.set(matchKey(b.name), [...(byName.get(matchKey(b.name)) ?? []), b]);
  }
  const readingsByBar = new Map<string, ExistingReading[]>();
  for (const r of readings) readingsByBar.set(r.bar_id, [...(readingsByBar.get(r.bar_id) ?? []), r]);
  const seenBars = new Map<string, PlannedRow>(), seenReadings = new Set<string>();

  const rows = body.map((cells, i): PlannedRow => {
    const get = (f: Field) => (col(f) >= 0 ? cells[col(f)] ?? "" : "");
    const fixes: string[] = [], warnings: string[] = [], errors: string[] = [], changes: string[] = [];
    const row: PlannedRow = { line: headerRow + i + 2, status: "new", bar: { name: "", city: "", address: "", lat: null, lng: null, verification: null }, match: null, reading: null, changes, fixes, warnings, errors };

    const rawName = get("name"), name = fixCase(tidy(rawName));
    if (name !== rawName.trim() && name) fixes.push(name !== tidy(rawName) ? "Fixed capitalization of the name" : "Cleaned up spaces in the name");
    if (!name) errors.push("No bar name");
    if (name.length > 200) errors.push("Name is over 200 characters");

    const split = splitCity(get("city"));
    let city = fixCase(split.city);
    if (split.state || split.zip) fixes.push("Moved state/ZIP out of the city");
    let address = tidy(get("address"));
    if (address && address === address.toUpperCase() && /[A-Z]/.test(address)) { address = fixCase(address); fixes.push("Fixed capitalization of the address"); }
    if (!city && address) { const c = cityFromAddress(address); if (c) { city = fixCase(c); fixes.push("Took the city from the address"); } }
    const zip = tidy(get("zip")).replace(/^(\d{5})(-?\d{4})?$/, "$1") || split.zip;
    const state = tidy(get("state")) || split.state;
    if (address && city && !address.split(",").slice(1).some((part) => matchKey(part).startsWith(matchKey(city)))) address = [address, city, [state, zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    else if (address && zip && !address.includes(zip)) address = `${address} ${zip}`;
    if (city.length > 120) errors.push("City is over 120 characters");
    if (address.length > 500) errors.push("Address is over 500 characters");

    const coords = parseCoords(get("lat"), get("lng"), get("coords"));
    let lat: number | null = null, lng: number | null = null;
    if (coords && "error" in coords) warnings.push(`${coords.error}. The bar is imported without a map pin.`);
    else if (coords) { lat = coords.lat; lng = coords.lng; if (coords.note) fixes.push(`Fixed: ${coords.note}`); }

    const verification = parseVerified(get("verification"));
    if (tidy(get("verification")) && !verification) warnings.push(`Didn't understand “${tidy(get("verification"))}” in Verified, so it was left as is`);
    row.bar = { name, city, address, lat, lng, verification };

    // Reading
    const rawTemp = tidy(get("temperature"));
    if (rawTemp) {
      const t = parseTemp(rawTemp);
      if (!t) errors.push(`“${rawTemp}” isn't a temperature`);
      else {
        if (t.note) fixes.push(`Temperature ${t.note}`);
        const unit = t.unit ?? parseUnit(get("unit")) ?? unitFromHeader;
        if (tidy(get("unit")) && !parseUnit(get("unit"))) warnings.push(`Didn't understand unit “${tidy(get("unit"))}”, used °${opts.defaultUnit}`);
        const u = unit ?? opts.defaultUnit;
        if (!unit && u === "F" && t.value >= -5 && t.value <= 12) errors.push(`${t.value}° looks like Celsius. Write it as ${t.value}C or set the unit column`);
        else if (u === "F" && (t.value < 15 || t.value > 80)) errors.push(`${t.value}°F isn't a believable beer temperature`);
        else if (u === "C" && (t.value < -10 || t.value > 27)) errors.push(`${t.value}°C isn't a believable beer temperature`);
        if (/[°º]|deg|[FC]\b/i.test(rawTemp) && String(t.value) !== rawTemp) fixes.push(`Read “${rawTemp}” as ${t.value}°${u}`);
        let measuredAt: string | null = null;
        const rawDate = tidy(get("date"));
        if (rawDate) {
          const d = parseDate(rawDate, now);
          if (!d) errors.push(`Couldn't read the date “${rawDate}”`);
          else if (d.at.getTime() > now.getTime() + 864e5) errors.push(`The date ${laDay(d.at)} is in the future`);
          else if (d.at.getUTCFullYear() < 2000) errors.push(`The date ${laDay(d.at)} is before 2000`);
          else { measuredAt = d.at.toISOString(); if (d.note) fixes.push(`Date ${d.note}`); }
        } else if (col("date") >= 0) warnings.push("No date, so this reading won't show as the bar's latest");
        row.reading = { temperature: t.value, unit: u, measuredAt, status: "new" };
      }
    } else if (tidy(get("date"))) warnings.push("Has a date but no temperature, so no reading is added");

    if (errors.length) { row.status = "error"; return row; }

    // Same bar twice in the file: readings are kept, bar details from the first row win.
    const fileKey = `${matchKey(name)}|${matchKey(city)}`;
    const first = seenBars.get(fileKey);
    const candidates = byKey.get(fileKey) ?? (!city ? byName.get(matchKey(name)) : undefined) ?? [];
    if (candidates.length > 1) { errors.push(`Matches ${candidates.length} bars already called “${name}”${city ? ` in ${city}` : ""}. Add the city or fix the duplicates first`); row.status = "error"; return row; }
    let match = first?.match ? existing.find((b) => b.id === first.match!.id)! : candidates[0];
    if (!match && !first) {
      const guessPin = lat !== null && lng !== null ? { lat, lng } : address ? pins?.get(pinKey(address)) ?? null : null;
      const likely = findLikely(name, city, address, guessPin, existing);
      if (likely && "ambiguous" in likely) {
        const names = likely.ambiguous.slice(0, 3).map((b) => `“${b.name}” (${b.city})`).join(" or ");
        const separate = opts.separate?.includes(row.line) ?? false;
        row.likely = { id: "", name: likely.ambiguous.map((b) => b.name).slice(0, 3).join(" or "), city: likely.ambiguous[0].city, reason: "could be more than one bar", separate, inFile: [name, city, address].filter(Boolean).join(", ") };
        if (separate) warnings.push(`Kept as a separate bar from ${names}, as you chose`);
        else { errors.push(`Might be the same as ${names}. Skipped: remove the extra bar in the app, or choose “It's a different bar”`); row.status = "error"; return row; }
      } else if (likely) {
        const separate = opts.separate?.includes(row.line) ?? false;
        row.likely = { id: likely.bar.id, name: likely.bar.name, city: likely.bar.city, reason: likely.reason, separate, inFile: [name, city, address].filter(Boolean).join(", ") };
        if (separate) warnings.push(`Kept as a separate bar from “${likely.bar.name}” (${likely.bar.city}), as you chose`);
        else { match = likely.bar; warnings.push(`Looks like “${likely.bar.name}” in ${likely.bar.city} (${likely.reason}), so it's matched to that bar instead of added twice`); }
      }
    }
    // Map pin from the address, only for bars that don't have one yet (never moves an existing pin).
    let pinLookup: "found" | "missing" | "pending" | null = null;
    if (lat === null && address && !first && (!match || match.lat === null) && pins) {
      const p = pins.get(pinKey(address));
      if (p) { lat = p.lat; lng = p.lng; row.bar.lat = lat; row.bar.lng = lng; pinLookup = "found"; fixes.push(`Placed the map pin from the address (found ${p.matched})`); }
      else pinLookup = p === null ? "missing" : "pending";
    }
    if (match) {
      row.match = { id: match.id, name: match.name, city: match.city };
      row.bar.name = match.name; row.bar.city = match.city;
      if (address && matchKey(address) !== matchKey(match.address)) changes.push("address");
      if (lat !== null && (match.lat === null || Math.abs(match.lat - lat) > 0.0005 || Math.abs((match.lng ?? 0) - (lng ?? 0)) > 0.0005)) changes.push("map pin");
      if (verification && verification !== match.verification) changes.push("verified");
    }
    if (first) {
      warnings.push(`Same bar as row ${first.line}; ${row.reading ? "its reading is added too" : "nothing new on this row"}`);
      fixes.splice(0, fixes.length, ...fixes.filter((f) => !/name|city/.test(f)));
      changes.length = 0;
    }

    if (row.reading) {
      const r = row.reading, rk = `${fileKey}|${dayKey(r.measuredAt)}|${toF(r.temperature, r.unit)}`;
      const recorded = match && (readingsByBar.get(match.id) ?? []).some((x) => sameTemp(Number(x.temperature), x.unit, r.temperature, r.unit) && dayKey(x.measured_at) === dayKey(r.measuredAt));
      if (recorded || seenReadings.has(rk)) {
        r.status = "duplicate";
        const i = warnings.indexOf("No date, so this reading won't show as the bar's latest"); if (i >= 0) warnings.splice(i, 1);
      }
      seenReadings.add(rk);
    }
    if (!first) seenBars.set(fileKey, row);
    row.status = first ? (row.reading?.status === "new" ? "reading" : "unchanged")
      : !match ? "new" : changes.length ? "update" : row.reading?.status === "new" ? "reading" : "unchanged";
    if ((!match || match.lat === null) && !first && lat === null) warnings.push(
      pinLookup === "missing" ? "Couldn't find this address on the map. Check it, or add coordinates or a Google Maps link"
      : pinLookup === "pending" ? "The map lookup timed out for this address. Upload the file again to place its pin"
      : !match ? "No map pin yet: add an address, coordinates or a Google Maps link" : "");
    const blank = warnings.indexOf(""); if (blank >= 0) warnings.splice(blank, 1);
    return row;
  });

  // A likely match still counts as that bar when the same bar repeats in the file.
  const ok = rows.filter((r) => r.status !== "error");
  const firstRows = ok.filter((r) => !r.warnings.some((w) => w.startsWith("Same bar as row")));
  return {
    headers, headerRow, mapping, rows,
    summary: {
      rows: rows.length,
      newBars: firstRows.filter((r) => r.status === "new").length,
      updatedBars: firstRows.filter((r) => r.status === "update").length,
      unchangedBars: firstRows.filter((r) => r.match && r.status !== "update").length,
      newReadings: ok.filter((r) => r.reading?.status === "new").length,
      duplicateReadings: ok.filter((r) => r.reading?.status === "duplicate").length,
      errors: rows.length - ok.length,
      fixed: rows.filter((r) => r.fixes.length).length,
      notOnMap: firstRows.filter((r) => r.status === "new" && r.bar.lat === null).length,
      likelyDuplicates: firstRows.filter((r) => r.likely && !r.likely.separate).length,
      pinned: firstRows.filter((r) => r.fixes.some((f) => f.startsWith("Placed the map pin"))).length,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Database

async function load(c: PoolClient | typeof pool, tenantId: string) {
  const [bars, readings] = await Promise.all([
    c.query<Existing>("SELECT id,name,city,address,lat,lng,verification,source_key FROM cbt_bars WHERE tenant_id=$1", [tenantId]),
    c.query<ExistingReading>("SELECT bar_id,temperature,unit,measured_at FROM cbt_readings WHERE tenant_id=$1", [tenantId]),
  ]);
  return { bars: bars.rows, readings: readings.rows };
}

/** Addresses that would give a bar its first map pin. */
export function addressesNeedingPins(plan: Plan, existing: Existing[]) {
  const lat = new Map(existing.map((b) => [b.id, b.lat]));
  return plan.rows.filter((r) => r.status !== "error" && r.bar.lat === null && r.bar.address && (!r.match || lat.get(r.match.id) == null)).map((r) => r.bar.address);
}

let geocoder: Geocoder = geocodeAddresses;
/** Tests swap in a fake so nothing leaves the machine. */
export function setGeocoder(g: Geocoder) { geocoder = g; }

async function lookUpPins(csv: string, opts: PlanOptions, bars: Existing[], readings: ExistingReading[]) {
  const needed = addressesNeedingPins(buildPlan(csv, opts, bars, readings), bars);
  return needed.length ? geocoder(needed) : new Map<string, Pin | null>();
}

export async function previewCsv(a: Actor, csv: string, input: unknown) {
  await authorize(a.tenantId, "directory"); owner(a);
  const opts = planOptions.parse(input);
  const { bars, readings } = await load(pool, a.tenantId);
  return buildPlan(csv, opts, bars, readings, new Date(), await lookUpPins(csv, opts, bars, readings));
}

// ---------------------------------------------------------------------------------------------
// Review before anything changes: an upload is saved as pending, an owner reviews the preview
// (against the directory as it is at that moment) and approves it, and only then is it applied.

const uploadId = z.string().uuid();
const MAX_PENDING = 20;

/** Save an upload for review. Checks the file reads, but changes nothing in the directory. */
export async function submitCsv(a: Actor, csv: string, input: unknown, fileName: string) {
  await authorize(a.tenantId, "directory"); owner(a);
  const opts = planOptions.parse(input);
  const { bars, readings } = await load(pool, a.tenantId);
  const plan = buildPlan(csv, opts, bars, readings, new Date(), await lookUpPins(csv, opts, bars, readings));
  const pending = (await pool.query("SELECT count(*)::int AS n FROM cbt_csv_uploads WHERE tenant_id=$1 AND status='pending'", [a.tenantId])).rows[0].n;
  if (pending >= MAX_PENDING) fail(409, "There are already 20 uploads waiting for review. Approve or discard some first.");
  const who = (await pool.query("SELECT name FROM staff_users WHERE id=$1", [a.id])).rows[0]?.name ?? "";
  const r = await pool.query(`INSERT INTO cbt_csv_uploads(tenant_id,file_name,csv,options,summary,uploaded_by,uploaded_by_name) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,uploaded_at`,
    [a.tenantId, fileName.slice(0, 120), csv, JSON.stringify(opts), JSON.stringify(plan.summary), a.id, who]);
  await audit(pool, a, "bars.csv_submitted", r.rows[0].id, { fileName: fileName.slice(0, 120), ...plan.summary });
  return { id: r.rows[0].id as string, status: "pending" as const, summary: plan.summary };
}

export async function listUploads(a: Actor) {
  await authorize(a.tenantId, "directory"); owner(a);
  const r = await pool.query(`SELECT id,file_name AS "fileName",status,summary,uploaded_by_name AS "uploadedBy",uploaded_at AS "uploadedAt",
      decided_by_name AS "decidedBy",decided_at AS "decidedAt",result
    FROM cbt_csv_uploads WHERE tenant_id=$1 AND (status='pending' OR decided_at > now() - interval '30 days')
    ORDER BY (status='pending') DESC, uploaded_at DESC LIMIT 30`, [a.tenantId]);
  return { uploads: r.rows };
}

export async function getUpload(a: Actor, id: unknown) {
  await authorize(a.tenantId, "directory"); owner(a);
  const r = await pool.query(`SELECT id,file_name AS "fileName",csv,options,status,uploaded_by_name AS "uploadedBy",uploaded_at AS "uploadedAt"
    FROM cbt_csv_uploads WHERE tenant_id=$1 AND id=$2`, [a.tenantId, uploadId.parse(id)]);
  return r.rows[0] ?? fail(404, "Upload not found");
}

/** Apply a reviewed upload. The reviewer's choices (column matches, unit, "different bar") come with the approval. */
export async function approveUpload(a: Actor, id: unknown, input: unknown) {
  await authorize(a.tenantId, "directory"); owner(a);
  const up = await getUpload(a, id);
  if (up.status !== "pending") fail(409, up.status === "approved" ? "This upload was already approved." : "This upload was discarded.");
  const opts = planOptions.parse(input ?? up.options);
  // Look addresses up before taking the lock: it's network time, and the review preview usually cached them.
  const before = await load(pool, a.tenantId);
  const pins = await lookUpPins(up.csv, opts, before.bars, before.readings);
  const who = (await pool.query("SELECT name FROM staff_users WHERE id=$1", [a.id])).rows[0]?.name ?? "";
  return transaction(async (c) => {
    // One import at a time per business, so two tabs can't add the same bar twice.
    await c.query("SELECT pg_advisory_xact_lock(hashtext('cbt_csv_import:' || $1))", [a.tenantId]);
    const still = (await c.query("SELECT status FROM cbt_csv_uploads WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [a.tenantId, up.id])).rows[0];
    if (still?.status !== "pending") fail(409, "Someone else already decided on this upload.");
    const result = await applyPlan(c, a, up.csv, opts, up.fileName, pins);
    await c.query(`UPDATE cbt_csv_uploads SET status='approved',options=$3,result=$4,decided_by=$5,decided_by_name=$6,decided_at=now() WHERE tenant_id=$1 AND id=$2`,
      [a.tenantId, up.id, JSON.stringify(opts), JSON.stringify(result), a.id, who]);
    await audit(c, a, "bars.csv_imported", up.id, { ...result, fileName: up.fileName });
    return result;
  });
}

export async function discardUpload(a: Actor, id: unknown) {
  await authorize(a.tenantId, "directory"); owner(a);
  const who = (await pool.query("SELECT name FROM staff_users WHERE id=$1", [a.id])).rows[0]?.name ?? "";
  const r = await pool.query(`UPDATE cbt_csv_uploads SET status='discarded',decided_by=$3,decided_by_name=$4,decided_at=now()
    WHERE tenant_id=$1 AND id=$2 AND status='pending' RETURNING id`, [a.tenantId, uploadId.parse(id), a.id, who]);
  if (!r.rowCount) fail(409, "This upload isn't waiting for review any more.");
  await audit(pool, a, "bars.csv_discarded", r.rows[0].id, {});
  return { ok: true };
}

async function applyPlan(c: PoolClient, a: Actor, csv: string, opts: PlanOptions, fileName: string, pins: Map<string, Pin | null>) {
  const source = `Spreadsheet upload${fileName ? ` (${fileName.slice(0, 120)})` : ""}`;
  {
    const { bars, readings } = await load(c, a.tenantId);
    const plan = buildPlan(csv, opts, bars, readings, new Date(), pins);
    const ids = new Map<string, string>();
    let newBars = 0, updatedBars = 0, newReadings = 0;
    for (const row of plan.rows) {
      if (row.status === "error") continue;
      const key = `${matchKey(row.bar.name)}|${matchKey(row.bar.city)}`;
      let barId = row.match?.id ?? ids.get(key);
      if (!barId) {
        const r = await c.query(`INSERT INTO cbt_bars(tenant_id,name,city,address,lat,lng,verification,source_key,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now())
          ON CONFLICT(tenant_id,source_key) DO UPDATE SET name=cbt_bars.name RETURNING id`,
          [a.tenantId, row.bar.name, row.bar.city, row.bar.address, row.bar.lat, row.bar.lng, row.bar.verification ?? "unverified", `csv:${slug(row.bar.name)}:${slug(row.bar.city)}`]);
        barId = r.rows[0].id as string; newBars++;
      } else if (row.status === "update" && !ids.has(key)) {
        await c.query(`UPDATE cbt_bars SET address=CASE WHEN $3<>'' THEN $3 ELSE address END,
            lat=COALESCE($4,lat),lng=CASE WHEN $4::float8 IS NULL THEN lng ELSE $5 END,verification=COALESCE($6,verification)
          WHERE tenant_id=$1 AND id=$2`, [a.tenantId, barId, row.bar.address, row.bar.lat, row.bar.lng, row.bar.verification]);
        updatedBars++;
      }
      ids.set(key, barId);
      if (row.reading?.status === "new") {
        const r = row.reading;
        const sourceKey = "csv:" + createHash("sha256").update([barId, toF(r.temperature, r.unit).toFixed(2), dayKey(r.measuredAt), r.measuredAt ?? ""].join("|")).digest("hex").slice(0, 32);
        const ins = await c.query(`INSERT INTO cbt_readings(tenant_id,bar_id,source_key,source,temperature,unit,measured_at) VALUES($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT(tenant_id,source_key) DO NOTHING`, [a.tenantId, barId, sourceKey, source, r.temperature, r.unit, r.measuredAt]);
        newReadings += ins.rowCount ?? 0;
      }
    }
    return { newBars, updatedBars, newReadings, skipped: plan.summary.errors, rows: plan.summary.rows };
  }
}
