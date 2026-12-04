import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { api, type Session } from "./api";
import "./ColdBeerPanel.css";
import { BarsPage } from "./ui2/BarsPage";

type Row = Record<string, any>;
type State = { bars: Row[]; partners: Row[]; locations: Row[]; staff: Row[]; assignments: Row[]; members: Row[]; plans: Row[]; memberControls: Row[]; offers: Row[]; store: Row | null; liveOffersEnabled: boolean; capabilities: string[]; synthetic: boolean };
type Tab = "directory" | "partners" | "offers" | "community" | "store" | "audit";
type Msg = { ok: boolean; text: string } | null;

const B = "/api/cbt";
const post = (url: string, body: unknown, method = "POST") => api<Row>(B + url, { method, body: JSON.stringify(body) });
const errText = (e: any) => {
  const issues = e?.payload?.issues as Array<{ path: unknown[]; message: string }> | undefined;
  const extra = e?.payload?.failedRow ? ` (imported ${e.payload.imported}, failed at row ${e.payload.failedRow})` : "";
  return (e?.message ?? "Request failed") + (issues?.length ? ": " + issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ") : "") + extra;
};
const num = (v: string) => (v.trim() === "" ? null : Number(v));
const iso = (v: string) => (v ? new Date(v).toISOString() : null);
const fmt = (v: unknown) => (v ? new Date(String(v)).toLocaleString() : "Unknown date");

function Notice() {
  return <div className="cbt-notice" data-testid="cbt-synthetic-notice"><div><strong>Synthetic sandbox only.</strong> Records here are test data. The directory import is not complete: the real dataset (139 rows, 136 readings, 135 mapped) has not been loaded. Offers are draft or test only; no live offers and no live Shopify store.</div></div>;
}
function Pager({ page, setPage, hasNext, total }: { page: number; setPage: (n: number) => void; hasNext: boolean; total?: number }) {
  return <div className="cbt-pager"><button disabled={page <= 1} onClick={() => setPage(page - 1)} data-testid="button-prev-page">Previous</button><span>Page {page}{total !== undefined ? ` of ${Math.max(1, Math.ceil(total / 25))} · ${total} total` : ""}</span><button disabled={!hasNext} onClick={() => setPage(page + 1)} data-testid="button-next-page">Next</button></div>;
}
function Card({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return <section className="card"><h2>{title}</h2>{sub && <p className="muted" style={{ fontSize: 12, margin: "0 0 12px" }}>{sub}</p>}{children}</section>;
}

export function ColdBeerPanel({ session }: { session: Session }) {
  // Owners get the v2 Bars page; the older tools (import, partners, offers, audit) sit behind "advanced".
  const [advanced, setAdvanced] = useState(false);
  if (session.staff.role === "staff") return <StaffRedeem />;
  if (!advanced) return <BarsPage onAdvanced={() => setAdvanced(true)} />;
  return <><button type="button" className="tv-crumb" onClick={() => setAdvanced(false)} data-testid="button-back-to-bars">← Back to bars</button><OwnerConsole /></>;
}

function OwnerConsole() {
  const [tab, setTab] = useState<Tab>("directory");
  const [state, setState] = useState<State | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const [rev, setRev] = useState(0);
  const load = useCallback(() => { setLoadErr(""); return api<State>(B + "/admin/state").then(setState).catch((e) => setLoadErr(errText(e))); }, []);
  useEffect(() => { load(); }, [load]);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); setMsg({ ok: true, text: ok }); await load(); setRev((r) => r + 1); return true; }
    catch (e) { setMsg({ ok: false, text: errText(e) }); return false; }
    finally { setBusy(false); }
  };
  // Each section belongs to a capability the business has switched on; the audit log is always available.
  const needs: Record<Tab, string | null> = { directory: "directory", partners: "offers", offers: "offers", community: "community", store: "store", audit: null };
  const allTabs: Array<[Tab, string]> = [["directory", "Directory"], ["partners", "Partners & staff"], ["offers", "Offers"], ["community", "Community"], ["store", "Store"], ["audit", "Audit log"]];
  if (loadErr && !state) return <div className="cbt"><div className="cbt-msg error" data-testid="text-cbt-error">{loadErr} <button onClick={load} data-testid="button-retry">Retry</button></div></div>;
  if (!state) return <div className="cbt"><div className="cbt-skel" /><div className="cbt-skel" /><div className="cbt-skel" /></div>;
  const ctx = { state, run, busy, rev };
  const tabs = allTabs.filter(([k]) => !needs[k] || state.capabilities.includes(needs[k]!));
  const current: Tab = tabs.some(([k]) => k === tab) ? tab : tabs[0][0];
  return (
    <div className="cbt">
      {state.synthetic && <Notice />}
      <div className="cbt-tabs" role="tablist" aria-label="Cold Beer Tracker sections">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={current === k} className={current === k ? "on" : ""} onClick={() => { setTab(k); setMsg(null); }} data-testid={`tab-cbt-${k}`}>{l}</button>)}</div>
      {msg && <p className={`cbt-msg ${msg.ok ? "success" : "error"}`} role="status" data-testid="text-cbt-message">{msg.text}</p>}
      {current === "directory" && <DirectoryTab {...ctx} />}
      {current === "partners" && <PartnersTab {...ctx} />}
      {current === "offers" && <OffersTab {...ctx} />}
      {current === "community" && <CommunityTab {...ctx} />}
      {current === "store" && <StoreTab {...ctx} />}
      {current === "audit" && <AuditTab rev={rev} />}
    </div>
  );
}
type Ctx = { state: State; run: (fn: () => Promise<unknown>, ok: string) => Promise<boolean>; busy: boolean; rev: number };

/* ---------- Directory ---------- */
const emptyBar = { sourceKey: "", name: "", city: "", address: "", lat: "", lng: "", verification: "unverified" };
function DirectoryTab({ state, run, busy, rev }: Ctx) {
  const [bar, setBar] = useState(emptyBar);
  const [rd, setRd] = useState({ barId: "", sourceKey: "", source: "", temperature: "", unit: "", measuredAt: "" });
  const [json, setJson] = useState("");
  const [f, setF] = useState({ name: "", city: "", lat: "", lng: "", radiusKm: "", minTemp: "", maxTemp: "", unit: "" });
  const [applied, setApplied] = useState(f);
  const [page, setPage] = useState(1);
  const [dir, setDir] = useState<{ items: Row[]; total: number } | null>(null);
  const [dirErr, setDirErr] = useState("");
  useEffect(() => {
    const q = new URLSearchParams({ page: String(page), pageSize: "25" });
    Object.entries(applied).forEach(([k, v]) => v.trim() && q.set(k, v.trim()));
    setDirErr("");
    api<{ items: Row[]; total: number }>(`${B}/admin/directory?${q}`).then(setDir).catch((e) => { setDir(null); setDirErr(errText(e)); });
  }, [applied, page, rev]);
  const saveBar = (e: FormEvent) => { e.preventDefault(); run(() => post("/admin/bars", { sourceKey: bar.sourceKey, name: bar.name, city: bar.city, address: bar.address, lat: num(bar.lat), lng: num(bar.lng), verification: bar.verification }), "Bar saved by source key").then((ok) => ok && setBar(emptyBar)); };
  const saveReading = (e: FormEvent) => { e.preventDefault(); run(() => post("/admin/readings", { barId: rd.barId, sourceKey: rd.sourceKey, source: rd.source, temperature: Number(rd.temperature), unit: rd.unit || null, measuredAt: iso(rd.measuredAt) }), "Reading saved"); };
  const doImport = () => {
    let rows: unknown;
    try { rows = JSON.parse(json); } catch { run(() => Promise.reject(new Error("Import file is not valid JSON")), ""); return; }
    run(async () => { const r = await post("/admin/import", rows); return r; }, "Import finished. Re-running the same file is safe; source keys deduplicate.");
  };
  const edit = (b: Row) => setBar({ sourceKey: b.source_key, name: b.name, city: b.city ?? "", address: b.address ?? "", lat: b.lat ?? "", lng: b.lng ?? "", verification: b.verification });
  return (
    <div className="cbt-grid">
      <Card title="Directory" sub="Temperature filters use Celsius; readings with unknown unit only match the unknown filter.">
        <form className="cbt-filters" onSubmit={(e) => { e.preventDefault(); setPage(1); setApplied(f); }}>
          {(["name", "city", "lat", "lng", "radiusKm", "minTemp", "maxTemp"] as const).map((k) => <label key={k}>{k}<input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} data-testid={`input-filter-${k}`} /></label>)}
          <label>Unit<select value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} data-testid="select-filter-unit"><option value="">Any</option><option>C</option><option>F</option><option value="unknown">Unknown</option></select></label>
          <button className="primary" data-testid="button-apply-filters">Search</button>
        </form>
        {dirErr && <p className="cbt-msg error">{dirErr}</p>}
        {!dir && !dirErr ? <div className="cbt-skel" /> : dir && dir.items.length === 0 ? <div className="empty"><h3>No bars match</h3><p>Add a bar or import a file.</p></div> : dir && (
          <div className="cbt-list">{dir.items.map((b) => <div className="cbt-item" key={b.id} data-testid={`row-bar-${b.id}`}><div><strong>{b.name}{b.partner && <span className="cbt-tag ok">Partner</span>}<span className="cbt-tag">{b.verification}</span></strong><small>{[b.city, b.address].filter(Boolean).join(" · ") || "No address"} · key {b.source_key}</small><small>{b.reading_id ? `${b.temperature}${b.unit ? "°" + b.unit : " (unit unknown)"} · ${fmt(b.measured_at)} · ${b.source}` : "No reading"}{b.distance_km != null ? ` · ${Number(b.distance_km).toFixed(1)} km` : ""}</small></div><div className="cbt-actions"><button onClick={() => edit(b)} data-testid={`button-edit-bar-${b.id}`}>Edit</button><button onClick={() => setRd({ ...rd, barId: b.id })} data-testid={`button-reading-bar-${b.id}`}>Add reading</button></div></div>)}</div>
        )}
        {dir && <Pager page={page} setPage={setPage} hasNext={page * 25 < dir.total} total={dir.total} />}
      </Card>
      <div className="cbt-stack">
        <Card title="Create or update bar" sub="An existing source key updates that bar.">
          <form onSubmit={saveBar}>
            <div className="cbt-row2"><label>Source key<input required value={bar.sourceKey} onChange={(e) => setBar({ ...bar, sourceKey: e.target.value })} data-testid="input-bar-sourcekey" /></label><label>Name<input required value={bar.name} onChange={(e) => setBar({ ...bar, name: e.target.value })} data-testid="input-bar-name" /></label></div>
            <div className="cbt-row2"><label>City<input value={bar.city} onChange={(e) => setBar({ ...bar, city: e.target.value })} data-testid="input-bar-city" /></label><label>Verification<select value={bar.verification} onChange={(e) => setBar({ ...bar, verification: e.target.value })} data-testid="select-bar-verification"><option>unverified</option><option>verified</option><option>disputed</option></select></label></div>
            <label>Address<input value={bar.address} onChange={(e) => setBar({ ...bar, address: e.target.value })} data-testid="input-bar-address" /></label>
            <div className="cbt-row2"><label>Latitude<input type="number" step="any" value={bar.lat} onChange={(e) => setBar({ ...bar, lat: e.target.value })} data-testid="input-bar-lat" /></label><label>Longitude<input type="number" step="any" value={bar.lng} onChange={(e) => setBar({ ...bar, lng: e.target.value })} data-testid="input-bar-lng" /></label></div>
            <button className="primary" disabled={busy} data-testid="button-save-bar">Save bar</button>
          </form>
        </Card>
        <Card title="Add reading" sub="Leave unit or date blank when the source does not state them.">
          <form onSubmit={saveReading}>
            <label>Bar<select required value={rd.barId} onChange={(e) => setRd({ ...rd, barId: e.target.value })} data-testid="select-reading-bar"><option value="">Choose bar</option>{state.bars.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
            <div className="cbt-row2"><label>Source key<input required value={rd.sourceKey} onChange={(e) => setRd({ ...rd, sourceKey: e.target.value })} data-testid="input-reading-sourcekey" /></label><label>Source<input required value={rd.source} onChange={(e) => setRd({ ...rd, source: e.target.value })} data-testid="input-reading-source" /></label></div>
            <div className="cbt-row3"><label>Temperature<input required type="number" step="any" value={rd.temperature} onChange={(e) => setRd({ ...rd, temperature: e.target.value })} data-testid="input-reading-temp" /></label><label>Unit<select value={rd.unit} onChange={(e) => setRd({ ...rd, unit: e.target.value })} data-testid="select-reading-unit"><option value="">Unknown</option><option>C</option><option>F</option></select></label><label>Measured<input type="datetime-local" value={rd.measuredAt} onChange={(e) => setRd({ ...rd, measuredAt: e.target.value })} data-testid="input-reading-date" /></label></div>
            <button className="primary" disabled={busy} data-testid="button-save-reading">Save reading</button>
          </form>
        </Card>
        <Card title="Restartable import" sub='JSON array (1–200) of {"bar": {...}, "reading"?: {sourceKey, source, temperature, unit, measuredAt}}. On failure, fix the row and re-run the same file.'>
          <div className="cbt-stack"><textarea rows={7} value={json} onChange={(e) => setJson(e.target.value)} placeholder='[{"bar":{"sourceKey":"syn-001","name":"Test Tap Room"},"reading":{"sourceKey":"syn-r-001","source":"synthetic","temperature":3.2,"unit":"C","measuredAt":null}}]' data-testid="input-import-json" /><button className="primary" disabled={busy || !json.trim()} onClick={doImport} data-testid="button-run-import">Run import</button></div>
        </Card>
      </div>
    </div>
  );
}

/* ---------- Partners ---------- */
function PartnersTab({ state, run, busy }: Ctx) {
  const [loc, setLoc] = useState({ barId: "", name: "" });
  const [asg, setAsg] = useState({ staffId: "", locationId: "" });
  const enrolled = useMemo(() => new Set(state.partners.filter((p) => p.enrolled).map((p) => p.bar_id)), [state.partners]);
  const barName = (id: string) => state.bars.find((b) => b.id === id)?.name ?? "Unknown bar";
  const locName = (id: string) => state.locations.find((l) => l.id === id)?.name ?? "Unknown location";
  const staffName = (id: string) => state.staff.find((s) => s.id === id)?.name ?? "Unknown staff";
  return (
    <div className="cbt-grid">
      <Card title="Partner enrollment" sub={`${enrolled.size} enrolled of ${state.bars.length} bars`}>
        {state.bars.length === 0 ? <div className="empty"><h3>No bars yet</h3><p>Create bars in the Directory section first.</p></div> :
          <div className="cbt-list">{state.bars.map((b) => { const on = enrolled.has(b.id); return <div className="cbt-item" key={b.id}><div><strong>{b.name}{on && <span className="cbt-tag ok">Enrolled</span>}</strong><small>{b.city || "No city"}</small></div><div className="cbt-actions"><button disabled={busy} onClick={() => run(() => post(`/admin/partners/${b.id}`, { enrolled: !on }, "PUT"), on ? "Partner un-enrolled" : "Partner enrolled")} data-testid={`button-toggle-partner-${b.id}`}>{on ? "Un-enroll" : "Enroll"}</button></div></div>; })}</div>}
      </Card>
      <div className="cbt-stack">
        <Card title="Locations" sub="Only enrolled partners can have locations.">
          <form onSubmit={(e) => { e.preventDefault(); run(() => post("/admin/locations", loc), "Location created").then((ok) => ok && setLoc({ barId: "", name: "" })); }}>
            <label>Partner<select required value={loc.barId} onChange={(e) => setLoc({ ...loc, barId: e.target.value })} data-testid="select-location-bar"><option value="">Choose partner</option>{state.bars.filter((b) => enrolled.has(b.id)).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
            <label>Location name<input required value={loc.name} onChange={(e) => setLoc({ ...loc, name: e.target.value })} data-testid="input-location-name" /></label>
            <button className="primary" disabled={busy} data-testid="button-create-location">Create location</button>
          </form>
          <div className="cbt-list" style={{ marginTop: 12 }}>{state.locations.map((l) => <div className="cbt-item" key={l.id}><div><strong>{l.name}</strong><small>{barName(l.bar_id)}{l.active === false ? " · inactive" : ""}</small></div></div>)}</div>
        </Card>
        <Card title="Staff assignments" sub="Staff see only assigned locations when confirming redemptions.">
          <form onSubmit={(e) => { e.preventDefault(); run(() => post("/admin/assignments", { ...asg, assigned: true }, "PUT"), "Staff assigned"); }}>
            <div className="cbt-row2"><label>Staff<select required value={asg.staffId} onChange={(e) => setAsg({ ...asg, staffId: e.target.value })} data-testid="select-assign-staff"><option value="">Choose</option>{state.staff.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.role})</option>)}</select></label><label>Location<select required value={asg.locationId} onChange={(e) => setAsg({ ...asg, locationId: e.target.value })} data-testid="select-assign-location"><option value="">Choose</option>{state.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label></div>
            <button className="primary" disabled={busy} data-testid="button-assign-staff">Assign</button>
          </form>
          <div className="cbt-list" style={{ marginTop: 12 }}>{state.assignments.length === 0 ? <p className="muted" style={{ fontSize: 12 }}>No assignments yet.</p> : state.assignments.map((a) => <div className="cbt-item" key={a.staff_id + a.location_id}><div><strong>{staffName(a.staff_id)}</strong><small>{locName(a.location_id)}</small></div><div className="cbt-actions"><button disabled={busy} onClick={() => run(() => post("/admin/assignments", { staffId: a.staff_id, locationId: a.location_id, assigned: false }, "PUT"), "Assignment revoked")} data-testid={`button-revoke-${a.staff_id}-${a.location_id}`}>Revoke</button></div></div>)}</div>
        </Card>
      </div>
    </div>
  );
}

/* ---------- Offers ---------- */
const local = (v?: string) => { if (!v) return ""; const d = new Date(v); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const blankOffer = { id: "", name: "", status: "draft", planIds: [] as string[], startsAt: "", endsAt: "", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, period: "day", resetHour: "0", networkCap: "1", locationCap: "1" };
function OffersTab({ state, run, busy }: Ctx) {
  const [o, setO] = useState(blankOffer);
  const edit = (r: Row) => { const c = r.config ?? {}; setO({ id: r.id, name: r.name, status: r.status, planIds: c.planIds ?? [], startsAt: local(c.startsAt), endsAt: local(c.endsAt), timezone: c.timezone ?? "", period: c.period ?? "day", resetHour: String(c.resetHour ?? 0), networkCap: String(c.networkCap ?? 1), locationCap: String(c.locationCap ?? 1) }); };
  const tzValid = useMemo(() => { try { new Intl.DateTimeFormat("en", { timeZone: o.timezone }); return !!o.timezone; } catch { return false; } }, [o.timezone]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!tzValid) { run(() => Promise.reject(new Error("Timezone is not a valid IANA zone")), ""); return; }
    if (o.startsAt && o.endsAt && new Date(o.startsAt) >= new Date(o.endsAt)) { run(() => Promise.reject(new Error("End must follow start")), ""); return; }
    const body: Row = { name: o.name, status: o.status, config: { planIds: o.planIds, startsAt: iso(o.startsAt), endsAt: iso(o.endsAt), timezone: o.timezone, period: o.period, resetHour: Number(o.resetHour), networkCap: Number(o.networkCap), locationCap: Number(o.locationCap) } };
    if (o.id) body.id = o.id;
    run(() => post("/admin/offers", body), o.id ? "Offer updated" : "Offer created").then((ok) => ok && setO(blankOffer));
  };
  const planName = (id: string) => state.plans.find((p) => p.id === id)?.name ?? id.slice(0, 8);
  return (
    <div className="cbt-grid">
      <Card title="Offer configurations" sub="Live offers are disabled. Test offers can be confirmed by staff; redeemed test offers are immutable.">
        {state.offers.length === 0 ? <div className="empty"><h3>No offers</h3><p>Draft one with the form.</p></div> :
          <div className="cbt-list">{state.offers.map((r) => <div className="cbt-item" key={r.id}><div><strong>{r.name}<span className={`cbt-tag ${r.status === "test" ? "warn" : ""}`}>{r.status}</span><span className="cbt-tag">v{r.version}</span></strong><small>{fmt(r.config?.startsAt)} to {fmt(r.config?.endsAt)} · {r.config?.timezone}</small><small>Per {r.config?.period}, resets {r.config?.resetHour}:00 · network cap {r.config?.networkCap}, location cap {r.config?.locationCap} · {r.config?.planIds?.length ? r.config.planIds.map(planName).join(", ") : "all plans"}</small></div><div className="cbt-actions"><button onClick={() => edit(r)} data-testid={`button-edit-offer-${r.id}`}>Edit</button></div></div>)}</div>}
      </Card>
      <Card title={o.id ? "Edit offer" : "New offer"}>
        <form onSubmit={submit}>
          <div className="cbt-row2"><label>Name<input required value={o.name} onChange={(e) => setO({ ...o, name: e.target.value })} data-testid="input-offer-name" /></label><label>Status<select value={o.status} onChange={(e) => setO({ ...o, status: e.target.value })} data-testid="select-offer-status"><option value="draft">Draft</option><option value="test">Test</option><option disabled>Live (not available)</option></select></label></div>
          <div className="cbt-row2"><label>Starts<input required type="datetime-local" value={o.startsAt} onChange={(e) => setO({ ...o, startsAt: e.target.value })} data-testid="input-offer-start" /></label><label>Ends<input required type="datetime-local" value={o.endsAt} onChange={(e) => setO({ ...o, endsAt: e.target.value })} data-testid="input-offer-end" /></label></div>
          <label>Timezone{!tzValid && <small className="error">Not a valid IANA timezone</small>}<input required value={o.timezone} onChange={(e) => setO({ ...o, timezone: e.target.value })} placeholder="America/Chicago" data-testid="input-offer-timezone" /></label>
          <div className="cbt-row2"><label>Period<select value={o.period} onChange={(e) => setO({ ...o, period: e.target.value })} data-testid="select-offer-period"><option value="day">Day</option><option value="week">Week</option><option value="month">Month</option></select></label><label>Reset hour (0–23)<input type="number" min={0} max={23} value={o.resetHour} onChange={(e) => setO({ ...o, resetHour: e.target.value })} data-testid="input-offer-reset" /></label></div>
          <div className="cbt-row2"><label>Network cap<input type="number" min={1} max={1000} value={o.networkCap} onChange={(e) => setO({ ...o, networkCap: e.target.value })} data-testid="input-offer-networkcap" /></label><label>Location cap<input type="number" min={1} max={1000} value={o.locationCap} onChange={(e) => setO({ ...o, locationCap: e.target.value })} data-testid="input-offer-locationcap" /></label></div>
          <fieldset><legend>Eligible plans (none = all)</legend><div className="cbt-plans">{state.plans.length === 0 ? <small>No plans</small> : state.plans.map((p) => <label className="cbt-check" key={p.id}><input type="checkbox" checked={o.planIds.includes(p.id)} onChange={(e) => setO({ ...o, planIds: e.target.checked ? [...o.planIds, p.id] : o.planIds.filter((x) => x !== p.id) })} data-testid={`check-plan-${p.id}`} />{p.name}</label>)}</div></fieldset>
          <div className="cbt-actions" style={{ justifyContent: "flex-start" }}><button className="primary" disabled={busy} data-testid="button-save-offer">{o.id ? "Save changes" : "Create offer"}</button>{o.id && <button type="button" onClick={() => setO(blankOffer)} data-testid="button-cancel-offer">Cancel</button>}</div>
        </form>
      </Card>
    </div>
  );
}

/* ---------- Community ---------- */
function CommunityTab({ state, run, busy, rev }: Ctx) {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState<Row[] | null>(null);
  const [qErr, setQErr] = useState("");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [mc, setMc] = useState({ memberId: "", reason: "", until: "" });
  useEffect(() => { setQErr(""); api<{ items: Row[] }>(`${B}/admin/moderation?page=${page}&pageSize=25`).then((d) => setQ(d.items)).catch((e) => setQErr(errText(e))); }, [page, rev]);
  const ctrl = (id: string) => state.memberControls.find((c) => c.member_id === id);
  const memberName = (id: string) => state.members.find((m) => m.id === id)?.name ?? "Member";
  const act = (id: string, action: string) => { const reason = reasons[id]?.trim(); if (!reason) { run(() => Promise.reject(new Error("Enter a reason first")), ""); return; } run(() => post(`/admin/moderation/${id}`, { action, reason }), `Post ${action} recorded`); };
  const control = (body: Row, ok: string) => { if (!mc.memberId || !mc.reason.trim()) { run(() => Promise.reject(new Error("Choose a member and enter a reason")), ""); return; } run(() => post(`/admin/member-controls/${mc.memberId}`, { ...body, reason: mc.reason }, "PUT"), ok); };
  const total = q?.[0]?.total;
  return (
    <div className="cbt-grid">
      <Card title="Moderation queue" sub="Reported or non-visible posts. Every action requires a reason and is audited.">
        {qErr && <p className="cbt-msg error">{qErr}</p>}
        {!q && !qErr ? <div className="cbt-skel" /> : q && q.length === 0 ? <div className="empty"><h3>Queue is clear</h3><p>No reports waiting.</p></div> : q && (
          <div className="cbt-list">{q.map((p) => <div className="cbt-item" key={p.id} style={{ flexDirection: "column", alignItems: "stretch" }}><div><strong>{memberName(p.author_id ?? p.member_id)}<span className="cbt-tag">{p.status}</span>{(p.reports ?? []).filter((r: Row) => r.status === "open").length > 0 && <span className="cbt-tag warn">{p.reports.filter((r: Row) => r.status === "open").length} open reports</span>}</strong><small>{p.body || "(content removed)"}</small><small>{(p.reports ?? []).map((r: Row) => r.reason).join(" · ")}</small></div><input placeholder="Reason (required)" value={reasons[p.id] ?? ""} onChange={(e) => setReasons({ ...reasons, [p.id]: e.target.value })} data-testid={`input-mod-reason-${p.id}`} /><div className="cbt-actions" style={{ justifyContent: "flex-start" }}>{["hide", "restore", "remove", "resolve"].map((a) => <button key={a} disabled={busy || (a === "restore" && p.status !== "hidden")} onClick={() => act(p.id, a)} data-testid={`button-mod-${a}-${p.id}`}>{a[0].toUpperCase() + a.slice(1)}</button>)}</div></div>)}</div>
        )}
        {q && <Pager page={page} setPage={setPage} hasNext={total !== undefined ? page * 25 < total : q.length === 25} total={total} />}
      </Card>
      <Card title="Member controls" sub="Moderator members act through the member app; this grants access server-side.">
        <div className="cbt-stack">
          <label>Member<select value={mc.memberId} onChange={(e) => setMc({ ...mc, memberId: e.target.value })} data-testid="select-control-member"><option value="">Choose member</option>{state.members.map((m) => <option key={m.id} value={m.id}>{m.name}{ctrl(m.id)?.moderator ? " (moderator)" : ""}</option>)}</select></label>
          {mc.memberId && <small data-testid="text-member-status">{ctrl(mc.memberId)?.moderator ? "Moderator" : "Not a moderator"} · {ctrl(mc.memberId)?.suspended_until && new Date(ctrl(mc.memberId)!.suspended_until) > new Date() ? `Suspended until ${fmt(ctrl(mc.memberId)!.suspended_until)}` : "Not suspended"}</small>}
          <label>Reason<input value={mc.reason} onChange={(e) => setMc({ ...mc, reason: e.target.value })} data-testid="input-control-reason" /></label>
          <div className="cbt-actions" style={{ justifyContent: "flex-start" }}><button disabled={busy} onClick={() => control({ moderator: true }, "Moderator granted")} data-testid="button-grant-moderator">Grant moderator</button><button disabled={busy} onClick={() => control({ moderator: false }, "Moderator removed")} data-testid="button-revoke-moderator">Remove moderator</button></div>
          <label>Suspend posting until<input type="datetime-local" value={mc.until} onChange={(e) => setMc({ ...mc, until: e.target.value })} data-testid="input-suspend-until" /></label>
          <div className="cbt-actions" style={{ justifyContent: "flex-start" }}><button disabled={busy || !mc.until} onClick={() => control({ suspendedUntil: iso(mc.until) }, "Member suspended")} data-testid="button-suspend">Suspend</button><button disabled={busy} onClick={() => control({ suspendedUntil: null }, "Suspension lifted")} data-testid="button-unsuspend">Lift suspension</button></div>
        </div>
      </Card>
    </div>
  );
}

/* ---------- Store ---------- */
function StoreTab({ state, run, busy }: Ctx) {
  const s = state.store ?? {};
  const connected = s.status === "mock_connected";
  const [catalog, setCatalog] = useState<Row[] | null>(null);
  const [catErr, setCatErr] = useState("");
  const [sel, setSel] = useState<string[]>(s.displayed_products ?? []);
  useEffect(() => { if (!connected) return; api<{ items: Row[] }>(`${B}/admin/store/catalog`).then((d) => setCatalog(d.items)).catch((e) => setCatErr(errText(e))); }, [connected]);
  return (
    <div className="cbt-grid">
      <Card title="Shopify connection" sub="Each business must authorize its own store. No shared credentials are used.">
        <div className="cbt-list">
          <div className="cbt-item"><div><strong>Status<span className={`cbt-tag ${connected ? "ok" : "warn"}`} data-testid="status-store">{connected ? "Mock connected" : String(s.status ?? "disconnected")}</span></strong><small>Website {s.website ?? "not set"} · Domain {s.domain ?? "none"}</small></div></div>
        </div>
        {!connected && <p className="muted" style={{ fontSize: 12 }}>Shopify is disconnected. Authorization stays pending until this business provides its permanent myshopify domain and grants access. Members cannot browse products or check out meanwhile.</p>}
        <div className="cbt-actions" style={{ justifyContent: "flex-start" }}><button className="primary" disabled={busy} onClick={() => run(() => post("/admin/store/authorize", {}), "Authorized")} data-testid="button-store-authorize">Request authorization</button><button disabled={busy} onClick={() => run(() => post("/admin/store/disconnect", {}), "Store disconnected")} data-testid="button-store-disconnect">Disconnect</button></div>
      </Card>
      <Card title="Displayed products" sub="Available only with a mock-connected sandbox store.">
        {!connected ? <div className="empty"><h3>Not connected</h3><p>Product selection unlocks after authorization.</p></div> : catErr ? <p className="cbt-msg error">{catErr}</p> : !catalog ? <div className="cbt-skel" /> : (
          <div className="cbt-stack">{catalog.map((p) => <label className="cbt-check" key={p.id}><input type="checkbox" checked={sel.includes(p.id)} onChange={(e) => setSel(e.target.checked ? [...sel, p.id] : sel.filter((x) => x !== p.id))} data-testid={`check-product-${p.id}`} />{p.title}</label>)}<button className="primary" disabled={busy} onClick={() => run(() => api(B + "/admin/store/products", { method: "PUT", body: JSON.stringify({ productIds: sel }) }), "Product selection saved")} data-testid="button-save-products">Save selection</button></div>
        )}
      </Card>
    </div>
  );
}

/* ---------- Audit ---------- */
function AuditTab({ rev }: { rev: number }) {
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<Row[] | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => { setErr(""); setItems(null); api<{ items: Row[] }>(`${B}/admin/audit?page=${page}&pageSize=25`).then((d) => setItems(d.items)).catch((e) => setErr(errText(e))); }, [page]);
  useEffect(() => { load(); }, [load, rev]);
  return (
    <Card title="Audit log" sub="Newest first.">
      {err ? <p className="cbt-msg error">{err} <button onClick={load}>Retry</button></p> : !items ? <div className="cbt-skel" /> : items.length === 0 ? <div className="empty"><h3>No entries</h3></div> :
        <div className="table-wrap"><table><thead><tr><th>When</th><th>Action</th><th>Entity</th><th>Actor</th></tr></thead><tbody>{items.map((a) => <tr key={a.id}><td>{fmt(a.created_at ?? a.at)}</td><td>{a.action}</td><td>{String(a.entity_id ?? "").slice(0, 8)}</td><td>{String(a.actor_id ?? "").slice(0, 8)}</td></tr>)}</tbody></table></div>}
      <Pager page={page} setPage={setPage} hasNext={(items?.length ?? 0) === 25} />
    </Card>
  );
}

/* ---------- Staff redemption ---------- */
function StaffRedeem() {
  const [data, setData] = useState<{ locations: Row[]; offers: Row[] } | null>(null);
  const [err, setErr] = useState("");
  const [form, setForm] = useState({ locationId: "", offerId: "", memberId: "" });
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [result, setResult] = useState<Row | null>(null);
  const load = () => { setErr(""); api<{ locations: Row[]; offers: Row[] }>(B + "/staff/state").then(setData).catch((e) => setErr(errText(e))); };
  useEffect(load, []);
  const set = (k: string, v: string) => { setForm({ ...form, [k]: v }); setKey(crypto.randomUUID()); setResult(null); setMsg(null); };
  const confirm = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      const r = await post("/staff/redemptions", { ...form, requestKey: key, confirmed: true });
      setResult(r); setMsg({ ok: true, text: r.replayed ? "Already confirmed earlier; showing the original receipt." : "Redemption confirmed." });
    } catch (e) { setMsg({ ok: false, text: errText(e) + ". Retrying reuses the same confirmation key, so it cannot double-redeem." }); }
    finally { setBusy(false); }
  };
  if (err) return <div className="cbt"><Notice /><p className="cbt-msg error">{err} <button onClick={load}>Retry</button></p></div>;
  if (!data) return <div className="cbt"><Notice /><div className="cbt-skel" /></div>;
  return (
    <div className="cbt">
      <Notice />
      <div className="cbt-grid">
        <Card title="Confirm redemption" sub="Only your assigned locations and test offers are listed.">
          {data.locations.length === 0 ? <div className="empty"><h3>No assigned locations</h3><p>Ask the owner to assign you to a partner location.</p></div> : (
            <form onSubmit={confirm}>
              <label>Location<select required value={form.locationId} onChange={(e) => set("locationId", e.target.value)} data-testid="select-redeem-location"><option value="">Choose</option>{data.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
              <label>Offer<select required value={form.offerId} onChange={(e) => set("offerId", e.target.value)} data-testid="select-redeem-offer"><option value="">Choose</option>{data.offers.map((o) => <option key={o.id} value={o.id}>{o.name} (test)</option>)}</select></label>
              <label>Member ID<input required value={form.memberId} onChange={(e) => set("memberId", e.target.value.trim())} placeholder="Member UUID from their pass" data-testid="input-redeem-member" /></label>
              <button className="primary" disabled={busy || !!result} data-testid="button-confirm-redeem">{busy ? "Confirming..." : msg && !msg.ok ? "Retry confirmation" : "Confirm redemption"}</button>
              {result && <button type="button" onClick={() => { setForm({ ...form, memberId: "" }); setKey(crypto.randomUUID()); setResult(null); setMsg(null); }} data-testid="button-next-redeem">Next member</button>}
            </form>
          )}
          {msg && <p className={`cbt-msg ${msg.ok ? "success" : "error"}`} style={{ marginTop: 12 }} data-testid="text-redeem-message">{msg.text}</p>}
        </Card>
        <Card title="Remaining allowance">
          {!result ? <p className="muted" style={{ fontSize: 13 }}>Balance appears after a confirmation.</p> : (
            <><div className="cbt-balance"><div><small>Network</small><strong data-testid="text-network-remaining">{result.balance?.networkRemaining}</strong></div><div><small>This location</small><strong data-testid="text-location-remaining">{result.balance?.locationRemaining}</strong></div></div>
              <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>Period {result.balance?.periodKey} ({result.balance?.period}, resets {result.balance?.resetHour}:00 {result.balance?.timezone})</p></>
          )}
        </Card>
      </div>
    </div>
  );
}
