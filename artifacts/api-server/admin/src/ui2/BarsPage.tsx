/* v2 Bars page (Cold Beer Tracker): every bar in one table with filters, a page per bar for logging a
   reading with the stepper, its history and details. The old tools (import, partners, audit log) stay
   one click away under "Import and advanced tools". */
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { FileUp, Plus, Search, Thermometer } from "lucide-react";
import { api } from "../api";
import { BackLink, Badge, BarRow, Button, LoadingRows, Message, UploadButton, Card, Chip, DataTable, EmptyState, Field, Segmented, Stepper, TempPill, tempWord, type Column } from "./index";
import { barF, errorText, fullDate, isNewBar, newReading, stale, toF, undated, useBars, usePhone, useSeenBars, when, type Bar, type Reading } from "./coldbeer-data";
import { BarsCsvImport, type PendingUpload } from "./BarsCsvImport";
import "./bars.css";

type Filter = "all" | "new" | "cold" | "warm" | "noreading" | "undated" | "stale" | "unverified";
type Sort = "coldest" | "name" | "recent";
const PAGE = 50;

const barParam = () => new URLSearchParams(window.location.search).get("bar");
function setBarParam(id: string | null, push = true) {
  const q = new URLSearchParams(window.location.search);
  if (id) q.set("bar", id); else q.delete("bar");
  const url = `${window.location.pathname}${q.toString() ? `?${q}` : ""}`;
  if (push) window.history.pushState({ ...window.history.state, tenvoBar: id }, "", url);
  else window.history.replaceState({ ...window.history.state, tenvoBar: id }, "", url);
}

const verificationBadge = (v: Bar["verification"]) =>
  v === "verified" ? <Badge tone="success">Verified</Badge> : v === "disputed" ? <Badge tone="warning">Disputed</Badge> : <Badge>Unverified</Badge>;

export function BarsPage({ onAdvanced }: { onAdvanced: () => void }) {
  const { bars, error, reload } = useBars();
  const [open, setOpen] = useState<string | null>(barParam);
  useEffect(() => { const pop = () => setOpen(barParam()); window.addEventListener("popstate", pop); return () => window.removeEventListener("popstate", pop); }, []);
  // Leaving the Bars place drops ?bar= so coming back opens the list.
  useEffect(() => () => { if (barParam()) setBarParam(null, false); }, []);
  const go = (id: string | null) => { setBarParam(id); setOpen(id); window.scrollTo({ top: 0 }); };
  // Opening a bar clears its "New" badge.
  const { seen, mark } = useSeenBars();
  useEffect(() => { if (open) mark([open]); }, [open, mark]);

  if (error && !bars) return <Message>{error} <Button size="sm" onClick={reload}>Try again</Button></Message>;
  if (!bars) return <LoadingRows label="Loading bars" />;
  const bar = open ? bars.find((b) => b.id === open) : undefined;
  if (open && bar) return <BarDetail bar={bar} onBack={() => go(null)} onChanged={reload} onDeleted={async () => { await reload(); go(null); }} />;
  return <BarsList bars={bars} seen={seen} onSeen={mark} onOpen={go} onAdded={async (id) => { await reload(); go(id); }} onAdvanced={onAdvanced} onImported={reload} />;
}

function BarsList({ bars, seen, onSeen, onOpen, onAdded, onAdvanced, onImported }: { bars: Bar[]; seen: Set<string>; onSeen: (ids: string[]) => void; onOpen: (id: string) => void; onAdded: (id: string) => void; onAdvanced: () => void; onImported: () => void }) {
  const [uploading, setUploading] = useState(false);
  const [reviewing, setReviewing] = useState<PendingUpload | null>(null);
  const [reviewTick, setReviewTick] = useState(0);
  const phone = usePhone();
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("coldest");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [adding, setAdding] = useState(false);
  useEffect(() => setLimit(PAGE), [filter, sort, query]);

  const counts = useMemo(() => ({
    all: bars.length,
    new: bars.filter((b) => isNewBar(b, seen)).length,
    cold: bars.filter((b) => (barF(b) ?? 99) <= 35).length,
    warm: bars.filter((b) => (barF(b) ?? -99) > 35).length,
    noreading: bars.filter((b) => barF(b) === null).length,
    undated: bars.filter(undated).length,
    stale: bars.filter(stale).length,
    unverified: bars.filter((b) => b.verification !== "verified").length,
  }), [bars, seen]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bars
      .filter((b) => !q || b.name.toLowerCase().includes(q) || b.city.toLowerCase().includes(q))
      .filter((b) => filter === "all" || (filter === "new" ? isNewBar(b, seen) : filter === "cold" ? (barF(b) ?? 99) <= 35 : filter === "warm" ? (barF(b) ?? -99) > 35 : filter === "noreading" ? barF(b) === null : filter === "undated" ? undated(b) : filter === "stale" ? stale(b) : b.verification !== "verified"))
      .sort((a, b) => sort === "name" ? a.name.localeCompare(b.name)
        : sort === "recent" ? (b.measured_at ? Date.parse(b.measured_at) : 0) - (a.measured_at ? Date.parse(a.measured_at) : 0)
        : (barF(a) ?? 999) - (barF(b) ?? 999) || a.name.localeCompare(b.name));
  }, [bars, filter, sort, query, seen]);
  // Bars with no reading are kept here but the app leaves them off the map until one is logged.
  const newBadge = (b: Bar) => (isNewBar(b, seen) || barF(b) === null) && <>{isNewBar(b, seen) && <Badge tone="brand">New</Badge>}{barF(b) === null && <Badge tone="warning">Not in app</Badge>}</>;

  const columns: Array<Column<Bar>> = [
    { key: "reading", label: "Reading", width: 96, render: (b) => <TempPill size="sm" value={barF(b)} /> },
    { key: "bar", label: "Bar", primary: true, render: (b) => <span className="tv-badges">{b.name}{newBadge(b)}</span> },
    { key: "city", label: "City", width: "20%", render: (b) => b.city || "—" },
    { key: "when", label: "Last reading", width: 140, render: (b) => <span className={undated(b) ? "tv-faint" : stale(b) ? "tv-warn-text" : undefined}>{when(b.measured_at, b.source)}</span> },
    { key: "status", label: "Status", width: 150, render: (b) => <span className="tv-badges">{verificationBadge(b.verification)}{b.partner && <Badge tone="brand">Partner</Badge>}</span> },
  ];
  const chips: Array<[Filter, string]> = [["all", "All"], ...(counts.new ? [["new", "New"] as [Filter, string]] : []), ["cold", "35° and under"], ["warm", "Warmer"], ...(counts.noreading ? [["noreading", "Not in app: no temperature"] as [Filter, string]] : []), ["undated", "No date yet"], ["stale", "Over 60 days"], ["unverified", "Not verified"]];

  return <div className="tv-bars">
    <div className="tv-bars__toolbar">
      <label className="tv-search-field"><Search size={16} aria-hidden /><input className="tv-search-field__input" type="search" placeholder="Search bars or cities" aria-label="Search bars or cities" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      <div className="tv-bars__actions">
        <Button size={phone ? "md" : "sm"} icon={<FileUp size={16} aria-hidden />} onClick={() => { setUploading((u) => !u); setAdding(false); }} aria-expanded={uploading}>Upload CSV</Button>
        <Button variant="primary" size={phone ? "md" : "sm"} icon={<Plus size={16} aria-hidden />} onClick={() => { setAdding((a) => !a); setUploading(false); }}>Add bar</Button>
      </div>
    </div>
    <PendingUploads key={reviewTick} reviewing={reviewing} onReview={(u) => { setReviewing(u); setUploading(false); setAdding(false); }} />
    {reviewing && <BarsCsvImport key={reviewing.id} review={reviewing} onClose={() => setReviewing(null)} onImported={onImported} onSubmitted={() => setReviewTick((t) => t + 1)} />}
    {uploading && <BarsCsvImport onClose={() => setUploading(false)} onImported={onImported} onSubmitted={() => setReviewTick((t) => t + 1)} />}
    {adding && <AddBar onCancel={() => setAdding(false)} onAdded={(id) => { setAdding(false); onAdded(id); }} />}
    <div className="tv-bars__filters">
      <div className="tv-chips" role="group" aria-label="Filter bars">{chips.map(([k, l]) => <Chip key={k} touch={phone} selected={filter === k} count={counts[k]} onClick={() => setFilter(k)} aria-pressed={filter === k}>{l}</Chip>)}</div>
      <div className="tv-bars__sort"><Segmented label="Sort bars" value={sort} onChange={setSort} options={[{ value: "coldest", label: "Coldest" }, { value: "recent", label: "Latest" }, { value: "name", label: "A–Z" }]} /></div>
    </div>
    <Card>
      {shown.length === 0
        ? <EmptyState icon={<Thermometer size={24} aria-hidden />} title={query ? "No bars match" : "Nothing here"} body={query ? `Nothing matches “${query}”. Check the spelling or clear the search.` : "No bars fit this filter right now."} action={<Button size="sm" onClick={() => { setQuery(""); setFilter("all"); }}>Show all bars</Button>} />
        : phone
          ? <div className="tv-barlist">{shown.slice(0, limit).map((b) => <BarRow key={b.id} name={b.name} badge={newBadge(b) || undefined} detail={b.city || undefined} when={when(b.measured_at, b.source)} temperature={barF(b)} onClick={() => onOpen(b.id)} />)}</div>
          : <DataTable columns={columns} rows={shown.slice(0, limit)} rowKey={(b) => b.id} onRowClick={(b) => onOpen(b.id)} />}
      {shown.length > 0 && <div className="tv-table-foot"><span>{Math.min(limit, shown.length)} of {shown.length} bars</span>{filter === "new" && <Button size="sm" onClick={() => { onSeen(shown.map((b) => b.id)); setFilter("all"); }}>Mark all as seen</Button>}{limit < shown.length && <Button size="sm" onClick={() => setLimit((l) => l + PAGE)}>Show more</Button>}</div>}
    </Card>
    <p className="tv-body-sm tv-muted tv-bars__advanced">Need to manage partners, see the audit log or use the older JSON import? <button type="button" className="tv-linkbtn" onClick={onAdvanced}>Import and advanced tools</button></p>
  </div>;
}

function AddBar({ onCancel, onAdded }: { onCancel: () => void; onAdded: (id: string) => void }) {
  const [v, setV] = useState({ name: "", city: "", address: "" });
  const [temp, setTemp] = useState(34);
  const [withReading, setWithReading] = useState(true);
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError("");
    if (v.name.trim().length < 2) { setError("Enter the bar's name as customers know it."); return; }
    setBusy(true);
    try {
      const slug = v.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
      const bar = await api<{ id: string }>("/api/cbt/admin/bars", { method: "POST", body: JSON.stringify({ name: v.name.trim(), city: v.city.trim(), address: v.address.trim(), lat: null, lng: null, verification: "unverified", sourceKey: `dashboard:${slug}-${crypto.randomUUID().slice(0, 8)}` }) });
      // The first reading is saved right after the bar, so it shows on the map with a temperature.
      if (withReading) {
        try { await api("/api/cbt/admin/readings", { method: "POST", body: JSON.stringify(newReading(bar.id, temp, new Date())) }); }
        catch (err) { setError(`Bar added, but the temperature didn't save: ${errorText(err)} Open the bar to log it.`); onAdded(bar.id); return; }
      }
      onAdded(bar.id);
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };
  return <Card title="Add a bar">
    <form className="tv-form tv-form--grid" onSubmit={submit}>
      <Field label="Bar name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} help="As customers know it." autoFocus maxLength={200} />
      <Field label="City" value={v.city} onChange={(e) => setV({ ...v, city: e.target.value })} maxLength={120} />
      <Field label="Street address" value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} help="Optional. Helps customers find it." maxLength={500} />
      <div className="tv-field tv-addbar__temp">
        <span className="tv-field__label">Temperature</span>
        {withReading
          ? <div className="tv-addbar__reading"><Stepper value={temp} onChange={setTemp} /><Badge tone={temp <= 35 ? "info" : "warning"}>{tempWord(temp)}</Badge></div>
          : <p className="tv-body-sm tv-muted">No reading yet. The bar shows on the map once you log one.</p>}
        <label className="tv-addbar__skip"><input type="checkbox" checked={!withReading} onChange={(e) => setWithReading(!e.target.checked)} /> Haven't measured it yet</label>
      </div>
      {error && <Message>{error}</Message>}
      <div className="tv-form__actions"><Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button><Button variant="primary" size="sm" type="submit" disabled={busy}>{busy ? "Adding…" : withReading ? `Add bar at ${temp}°` : "Add bar"}</Button></div>
    </form>
  </Card>;
}

function BarDetail({ bar, onBack, onChanged, onDeleted }: { bar: Bar; onBack: () => void; onChanged: () => Promise<unknown>; onDeleted: () => Promise<unknown> }) {
  const last = barF(bar);
  const [temp, setTemp] = useState(last ?? 34);
  const [history, setHistory] = useState<Reading[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const loadHistory = () => api<{ readings: Reading[] }>(`/api/cbt/admin/bars/${bar.id}/readings`).then((d) => setHistory(d.readings)).catch((e) => setHistoryError(errorText(e)));
  useEffect(() => { loadHistory(); }, [bar.id]);

  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      await api("/api/cbt/admin/readings", { method: "POST", body: JSON.stringify(newReading(bar.id, temp, new Date())) });
      setMsg({ ok: true, text: `Saved ${temp}°. It shows in the app within a minute.` });
      await Promise.all([loadHistory(), onChanged()]);
    } catch (e) { setMsg({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };

  return <div className="tv-bar-detail">
    <BackLink label="All bars" onClick={onBack} />
    <div className="tv-bar-detail__head">
      <div><h2 className="tv-heading">{bar.name}</h2><p className="tv-body-sm tv-muted">{[bar.city, bar.address].filter(Boolean).join(" · ") || "No address yet"}</p></div>
      <span className="tv-badges">{verificationBadge(bar.verification)}{bar.partner && <Badge tone="brand">Partner</Badge>}</span>
    </div>
    <div className="tv-bar-detail__grid">
      <Card title="Log a reading" className="tv-log">
        <div className="tv-log__body">
          <p className="tv-body-sm tv-muted">{last === null ? "No reading yet. Start from 34° and adjust." : `Last reading ${last}° · ${undated(bar) ? `${when(bar.measured_at, bar.source).replace(/^Imported/, "imported")}, date measured unknown` : when(bar.measured_at)}. One tap is one degree.`}</p>
          <Stepper value={temp} onChange={setTemp} />
          <div className="tv-log__verdict"><Badge tone={temp <= 35 ? "info" : "warning"}>{tempWord(temp)}</Badge></div>
          <Button variant="primary" size="lg" block onClick={save} disabled={busy}>{busy ? "Saving…" : `Save ${temp}°`}</Button>
          {msg && <Message tone={msg.ok ? "ok" : "error"}>{msg.text}</Message>}
        </div>
      </Card>
      <Card title="Reading history" action={history && <span className="tv-meta tv-faint">{history.length} {history.length === 1 ? "reading" : "readings"}</span>}>
        {historyError ? <div className="tv-pad"><Message>{historyError}</Message></div>
          : !history ? <div className="tv-pad"><LoadingRows label="Loading readings" rows={2} /></div>
          : history.length === 0 ? <EmptyState title="No readings yet" body="Log the first one and it shows in the app within a minute." />
          : <ul className="tv-history">{history.map((r) => { const f = toF(r.temperature, r.unit); return <li key={r.id}><TempPill size="sm" value={f} /><span><span className="tv-label">{fullDate(r.measured_at, r.source)}</span><span className="tv-meta tv-faint">{r.source}</span></span></li>; })}</ul>}
      </Card>
    </div>
    <BarVideo barId={bar.id} />
    <BarDetails bar={bar} onSaved={onChanged} />
    <DeleteBar bar={bar} onDeleted={onDeleted} />
  </div>;
}

function DeleteBar({ bar, onDeleted }: { bar: Bar; onDeleted: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const remove = async () => {
    if (!window.confirm(`Delete ${bar.name}? Its readings and video are deleted too, and it disappears from the app. This can't be undone.`)) return;
    setBusy(true); setError("");
    try { await api(`/api/cbt/admin/bars/${bar.id}`, { method: "DELETE" }); await onDeleted(); }
    catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return <Card title="Delete bar">
    <div className="tv-form">
      <p className="tv-body-sm tv-muted">Removes the bar, its reading history and its video from Tenvo and the app.</p>
      {error && <Message>{error}</Message>}
      <div className="tv-form__actions"><Button variant="danger" size="sm" onClick={remove} disabled={busy}>{busy ? "Deleting…" : "Delete bar"}</Button></div>
    </div>
  </Card>;
}

function BarDetails({ bar, onSaved }: { bar: Bar; onSaved: () => Promise<unknown> }) {
  const [v, setV] = useState({ name: bar.name, city: bar.city, address: bar.address, verification: bar.verification });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setV({ name: bar.name, city: bar.city, address: bar.address, verification: bar.verification }), [bar.id]);
  const dirty = v.name !== bar.name || v.city !== bar.city || v.address !== bar.address || v.verification !== bar.verification;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setMsg(null);
    if (v.name.trim().length < 2) { setMsg({ ok: false, text: "Enter the bar's name." }); return; }
    setBusy(true);
    try {
      // Same source key updates this bar in place; coordinates are kept as they are.
      await api("/api/cbt/admin/bars", { method: "POST", body: JSON.stringify({ name: v.name.trim(), city: v.city.trim(), address: v.address.trim(), lat: bar.lat, lng: bar.lng, verification: v.verification, sourceKey: bar.source_key }) });
      await onSaved(); setMsg({ ok: true, text: "Details saved." });
    } catch (err) { setMsg({ ok: false, text: errorText(err) }); } finally { setBusy(false); }
  };
  return <Card title="Details">
    <form className="tv-form tv-form--grid" onSubmit={submit}>
      <Field label="Bar name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={200} />
      <Field label="City" value={v.city} onChange={(e) => setV({ ...v, city: e.target.value })} maxLength={120} />
      <Field label="Street address" value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} maxLength={500} />
      <div className="tv-field"><span className="tv-field__label">Verification</span><Segmented label="Verification" value={v.verification} onChange={(verification) => setV({ ...v, verification })} options={[{ value: "unverified", label: "Unverified" }, { value: "verified", label: "Verified" }, { value: "disputed", label: "Disputed" }]} /></div>
      {msg && <Message tone={msg.ok ? "ok" : "error"}>{msg.text}</Message>}
      <div className="tv-form__actions"><Button variant="primary" size="sm" type="submit" disabled={busy || !dirty}>{busy ? "Saving…" : "Save details"}</Button></div>
    </form>
  </Card>;
}

type Video = { url: string; posterUrl?: string | null; durationSeconds?: number | null; updatedAt: string };
/** The video's length, read in the browser (the server can't measure it). */
const measure = (url: string) => new Promise<number | null>((resolve) => {
  const el = document.createElement("video"); el.preload = "metadata"; el.muted = true; el.src = url;
  const done = (v: number | null) => { el.removeAttribute("src"); el.load(); resolve(v); };
  el.onloadedmetadata = () => done(Number.isFinite(el.duration) ? Math.round(el.duration) : null);
  el.onerror = () => done(null); setTimeout(() => done(null), 15000);
});
const mmss = (s?: number | null) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "");

/** One video per bar. A new upload replaces the old one; it shows on the bar's page in the app. */
function BarVideo({ barId }: { barId: string }) {
  const [video, setVideo] = useState<Video | null | undefined>(undefined);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api<{ video: Video | null }>(`/api/cbt/admin/bars/${barId}/video`).then((d) => setVideo(d.video)).catch((e) => { setVideo(null); setMsg({ ok: false, text: errorText(e) }); });
  useEffect(() => { setMsg(null); load(); }, [barId]);
  const save = async (url: string) => {
    setBusy(true); setMsg(null);
    try {
      const durationSeconds = await measure(url);
      const r = await api<{ video: Video }>(`/api/cbt/admin/bars/${barId}/video`, { method: "PUT", body: JSON.stringify({ url, durationSeconds }) });
      setVideo(r.video ?? { url, durationSeconds, updatedAt: new Date().toISOString() });
      setMsg({ ok: true, text: "Video saved. It shows on this bar's page in the app within a minute." });
    } catch (e) { setMsg({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!window.confirm("Remove this bar's video? It disappears from the app.")) return;
    setBusy(true); setMsg(null);
    try { await api(`/api/cbt/admin/bars/${barId}/video`, { method: "DELETE" }); setVideo(null); setMsg({ ok: true, text: "Video removed." }); }
    catch (e) { setMsg({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };
  return <Card title="Video" action={video?.durationSeconds ? <span className="tv-meta tv-faint">{mmss(video.durationSeconds)}</span> : undefined}>
    <div className="tv-form">
      {video === undefined ? <LoadingRows label="Loading video" rows={1} />
        : video ? <video className="tv-barvideo" src={video.url} poster={video.posterUrl ?? undefined} controls playsInline preload="metadata" />
        : <p className="tv-body-sm tv-muted tv-flush">No video yet. Add a short clip of the taps or a pour. Vertical works best.</p>}
      {msg && <Message tone={msg.ok ? "ok" : "error"}>{msg.text}</Message>}
      <div className="tv-form__actions tv-form__actions--start">
        <UploadButton accept="video" label={video ? "Replace video" : "Upload video"} disabled={busy} onUploaded={(m) => save(m.url)} />
        {video && <Button size="sm" variant="ghost" disabled={busy} onClick={remove}>Remove</Button>}
      </div>
      <p className="tv-meta tv-faint tv-flush">One video per bar. Uploading a new one replaces it. MP4 or MOV, up to 200 MB.</p>
    </div>
  </Card>;
}

type UploadSummary = { id: string; fileName: string; status: "pending" | "approved" | "discarded"; uploadedBy: string; uploadedAt: string;
  summary: { newBars?: number; updatedBars?: number; newReadings?: number; errors?: number; likelyDuplicates?: number } };

/** Spreadsheet uploads waiting for an owner to review and approve them. */
function PendingUploads({ reviewing, onReview }: { reviewing: PendingUpload | null; onReview: (u: PendingUpload) => void }) {
  const [uploads, setUploads] = useState<UploadSummary[] | null>(null);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState("");
  useEffect(() => { api<{ uploads: UploadSummary[] }>("/api/cbt/admin/bars/csv-uploads").then((r) => setUploads(r.uploads), (e) => setError(errorText(e))); }, []);
  const pending = (uploads ?? []).filter((u) => u.status === "pending" && u.id !== reviewing?.id);
  if (error) return <Message>{error}</Message>;
  if (!pending.length) return null;
  const open = async (id: string) => {
    setOpening(id);
    try { onReview(await api<PendingUpload>(`/api/cbt/admin/bars/csv-uploads/${id}`)); } catch (e) { setError(errorText(e)); } finally { setOpening(""); }
  };
  const parts = (s: UploadSummary["summary"]) => [s.newBars && `${s.newBars} new ${s.newBars === 1 ? "bar" : "bars"}`, s.updatedBars && `${s.updatedBars} ${s.updatedBars === 1 ? "update" : "updates"}`,
    s.newReadings && `${s.newReadings} ${s.newReadings === 1 ? "reading" : "readings"}`, s.likelyDuplicates && `${s.likelyDuplicates} likely ${s.likelyDuplicates === 1 ? "duplicate" : "duplicates"}`].filter(Boolean).join(", ");
  return <Card title={`${pending.length} ${pending.length === 1 ? "upload" : "uploads"} waiting for review`}>
    <ul className="tv-pending">
      {pending.map((u) => <li key={u.id} className="tv-pending__row">
        <span className="tv-pending__text"><strong>{u.fileName || "Spreadsheet"}</strong>
          <span className="tv-body-sm tv-muted">{u.uploadedBy || "Someone"} · {new Date(u.uploadedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}{parts(u.summary) && ` · ${parts(u.summary)}`}</span></span>
        <Button size="sm" variant="primary" onClick={() => open(u.id)} disabled={!!opening}>{opening === u.id ? "Opening…" : "Review"}</Button>
      </li>)}
    </ul>
    <p className="tv-body-sm tv-muted tv-flush">Nothing from these files is in the app yet. Review each one and approve it to publish.</p>
  </Card>;
}
