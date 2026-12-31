// Address → map pin for the bars spreadsheet upload.
//
// US Census geocoder first (free, no key, street addresses); OpenStreetMap Nominatim as a fallback
// for addresses the Census can't place (business names, partial addresses). Nominatim's policy is
// at most one request a second with an identifying User-Agent, so fallbacks are rate-limited and
// capped per upload. Results are cached in memory so the preview and the import that follows don't
// look the same address up twice. Only bar addresses are sent, nothing about people.

export type Pin = { lat: number; lng: number; matched: string; via: "census" | "osm" };

const CENSUS = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";
const OSM = "https://nominatim.openstreetmap.org/search";
const UA = "Tenvo/1.0 (https://tenvo.app)";
const cache = new Map<string, Pin | null>();
const CACHE_MAX = 5000;
let lastOsm = 0;

export const pinKey = (address: string) => address.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function remember(k: string, v: Pin | null) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(k, v);
}

const inRange = (lat: number, lng: number) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

async function getJson(url: URL, ms: number) {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json() as Promise<any>;
}

async function census(address: string): Promise<Pin | null> {
  const u = new URL(CENSUS);
  u.searchParams.set("address", address); u.searchParams.set("benchmark", "Public_AR_Current"); u.searchParams.set("format", "json");
  const m = (await getJson(u, 8000))?.result?.addressMatches?.[0];
  const lat = Number(m?.coordinates?.y), lng = Number(m?.coordinates?.x);
  return m && inRange(lat, lng) ? { lat: +lat.toFixed(6), lng: +lng.toFixed(6), matched: String(m.matchedAddress ?? ""), via: "census" } : null;
}

async function osm(address: string): Promise<Pin | null> {
  const wait = lastOsm + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastOsm = Date.now();
  const u = new URL(OSM);
  u.searchParams.set("q", address); u.searchParams.set("format", "jsonv2"); u.searchParams.set("limit", "1"); u.searchParams.set("countrycodes", "us");
  const m = (await getJson(u, 8000))?.[0];
  const lat = Number(m?.lat), lng = Number(m?.lon);
  return m && inRange(lat, lng) ? { lat: +lat.toFixed(6), lng: +lng.toFixed(6), matched: String(m.display_name ?? ""), via: "osm" } : null;
}

export type Geocoder = (addresses: string[]) => Promise<Map<string, Pin | null>>;

/** Looks up each address once. Addresses not reached within the time budget are left out of the result (not cached), so a later upload retries them. */
export const geocodeAddresses: Geocoder = async (addresses) => {
  const out = new Map<string, Pin | null>();
  const todo: string[] = [];
  for (const a of new Set(addresses.map((x) => x.trim()).filter(Boolean))) {
    const k = pinKey(a);
    if (cache.has(k)) out.set(k, cache.get(k)!); else todo.push(a);
  }
  const deadline = Date.now() + 40_000;
  const missed: string[] = [];
  // Census: a few at a time.
  for (let i = 0; i < todo.length && Date.now() < deadline; i += 6) {
    await Promise.all(todo.slice(i, i + 6).map(async (a) => {
      try { const p = await census(a); if (p) { out.set(pinKey(a), p); remember(pinKey(a), p); } else missed.push(a); }
      catch { /* network trouble: not cached, retried next upload */ }
    }));
  }
  // OpenStreetMap: one a second, at most 20 per upload.
  for (const a of missed.slice(0, 20)) {
    if (Date.now() > deadline) break;
    try { const p = await osm(a); out.set(pinKey(a), p); remember(pinKey(a), p); }
    catch { /* not cached */ }
  }
  return out;
};

export function clearGeocodeCache() { cache.clear(); }
