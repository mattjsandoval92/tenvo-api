/* Bars page: upload a spreadsheet of bars and readings. The server reads the CSV, matches the columns,
   tidies the values and matches bars already in the directory; this screen shows that plan.
   Uploading only sends the file for review. An owner then opens it (review mode), checks the same
   preview against the directory as it is then, and approves it; only approval changes the app.
   Approving the same file twice adds nothing. */
import { useEffect, useId, useMemo, useState, type ChangeEvent } from "react";
import { api } from "../api";
import { FileUp } from "lucide-react";
import { Badge, Button, Card, Chip, Message, Segmented, Select, errorText } from "./index";

type Field = "name" | "city" | "address" | "state" | "zip" | "lat" | "lng" | "coords" | "temperature" | "unit" | "date" | "verification" | "ignore";
const FIELDS: Array<[Field, string]> = [
  ["name", "Bar name"], ["city", "City"], ["address", "Address"], ["state", "State"], ["zip", "ZIP code"],
  ["lat", "Latitude"], ["lng", "Longitude"], ["coords", "Map link or coordinates"], ["temperature", "Temperature"],
  ["unit", "Unit (F or C)"], ["date", "Date measured"], ["verification", "Verified"], ["ignore", "Don't import"],
];
type Status = "new" | "update" | "reading" | "unchanged" | "error";
type Row = {
  line: number; status: Status;
  bar: { name: string; city: string; address: string; lat: number | null; lng: number | null };
  match: { id: string } | null;
  likely?: { id: string; name: string; city: string; reason: string; separate: boolean; inFile?: string };
  reading: { temperature: number; unit: "F" | "C"; measuredAt: string | null; status: "new" | "duplicate" } | null;
  changes: string[]; fixes: string[]; warnings: string[]; errors: string[];
};
type Plan = {
  headers: string[]; mapping: Field[]; rows: Row[];
  summary: { rows: number; newBars: number; updatedBars: number; unchangedBars: number; newReadings: number; duplicateReadings: number; errors: number; fixed: number; notOnMap: number; pinned?: number; likelyDuplicates?: number };
};
type Result = { newBars: number; updatedBars: number; newReadings: number; skipped: number; rows: number };
export type PendingUpload = { id: string; fileName: string; csv: string; options: { mapping?: Field[]; defaultUnit?: "F" | "C"; separate?: number[] }; uploadedBy: string; uploadedAt: string };
type View = "all" | "likely" | "changes" | "fixed" | "problems";

const MAX_BYTES = 2 * 1024 * 1024;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function send<T>(path: string, csv: string, params: Record<string, string>): Promise<T> {
  const q = new URLSearchParams(params).toString();
  const res = await fetch(`/api/cbt/admin/bars/${path}${q ? `?${q}` : ""}`, { method: "POST", credentials: "include", headers: { "Content-Type": "text/csv" }, body: csv });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { message?: string }).message ?? `Request failed (${res.status})`);
  return body as T;
}

const STATUS: Record<Status, [string, "neutral" | "brand" | "success" | "warning" | "danger"]> = {
  new: ["New bar", "brand"], update: ["Update", "success"], reading: ["New reading", "success"], unchanged: ["Already there", "neutral"], error: ["Skipped", "danger"],
};
const dateText = (iso: string | null) => iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" }) : "No date";


type Flag = { label: string; tone: "danger" | "warning" | "neutral"; detail: string };
/** Short labels for what's wrong or missing on a row, so a reviewer can scan the list. The full note is the tooltip, and shows when the row is opened. */
function rowFlags(r: Row): Flag[] {
  const f: Flag[] = [];
  const add = (label: string, tone: Flag["tone"], detail: string) => { if (!f.some((x) => x.label === label)) f.push({ label, tone, detail }); };
  for (const e of r.errors) {
    if (/Might be the same as|Matches \d+ bars already/.test(e)) add("Duplicate: not added", "danger", e);
    else if (/temperature|Celsius|°/.test(e)) add("Bad temperature", "danger", e);
    else if (/date/i.test(e)) add("Bad date", "danger", e);
    else if (/No bar name/.test(e)) add("No name", "danger", e);
    else add("Skipped", "danger", e);
  }
  if (r.likely && !r.likely.separate && r.status !== "error") add("Possible duplicate", "warning", `Matched to “${r.likely.name}” in ${r.likely.city} (${r.likely.reason}). If it's a different bar, open the row and choose “It's a different bar”.`);
  for (const w of r.warnings) {
    if (/Couldn't find this address/.test(w)) add("Address not found", "warning", w);
    else if (/timed out/.test(w)) add("Map lookup timed out", "warning", w);
    else if (/No map pin yet/.test(w)) add("No map pin", "warning", w);
    else if (/without a map pin/.test(w)) add("Bad map link", "warning", w);
    else if (/Same bar as row/.test(w)) add("Repeated in file", "neutral", w);
    else if (/No date/.test(w)) add("No date", "neutral", w);
    else if (/Kept as a separate bar/.test(w)) add("Kept separate", "neutral", w);
    else if (!/Looks like/.test(w)) add("Check this", "warning", w);
  }
  if (r.status !== "error") {
    if (!r.bar.address && (r.status === "new" || !r.match)) add("No address", "neutral", "The file has no street address for this bar.");
    if (!r.reading && !r.warnings.some((w) => /no temperature/.test(w))) add(r.status === "new" || !r.match ? "No temperature: not in app" : "No temperature", r.status === "new" || !r.match ? "warning" : "neutral",
      r.status === "new" || !r.match ? "Missing data: the file has no temperature for this bar. It's saved in Tenvo but won't show in the app until a temperature is logged (Bars › the bar › Log reading)." : "The file has no temperature for this bar, so no new reading is added. The bar's last reading stays.");
  }
  return f;
}
const FLAG_TONE: Record<Flag["tone"], "danger" | "warning" | "neutral"> = { danger: "danger", warning: "warning", neutral: "neutral" };

export function BarsCsvImport({ onClose, onImported, onSubmitted, review }: { onClose: () => void; onImported: () => void; onSubmitted?: () => void; review?: PendingUpload }) {
  const inputId = useId();
  const [file, setFile] = useState<{ name: string; text: string } | null>(review ? { name: review.fileName, text: review.csv } : null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [mapping, setMapping] = useState<Field[] | null>(review?.options.mapping ?? null);
  const [unit, setUnit] = useState<"F" | "C">(review?.options.defaultUnit ?? "F");
  const [sent, setSent] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [openRows, setOpenRows] = useState<Set<number>>(new Set());
  const toggleRow = (line: number) => setOpenRows((o) => { const n = new Set(o); n.has(line) ? n.delete(line) : n.add(line); return n; });
  const [busy, setBusy] = useState<"" | "reading" | "importing">("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [view, setView] = useState<View>("all");
  // Rows the owner says are a different bar from the duplicate we suggested.
  const [separate, setSeparate] = useState<number[]>(review?.options.separate ?? []);
  // Review mode: show the preview of the saved file straight away.
  useEffect(() => { if (review) preview(review.csv, review.options.mapping ?? null, review.options.defaultUnit ?? "F", review.options.separate ?? []); }, [review?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const preview = async (text: string, map: Field[] | null, u: "F" | "C", sep: number[] = separate) => {
    setBusy("reading"); setError("");
    try {
      const p = await send<Plan>("import-csv/preview", text, { defaultUnit: u, ...(map ? { mapping: JSON.stringify(map) } : {}), ...(sep.length ? { separate: JSON.stringify(sep) } : {}) });
      setPlan(p); setMapping(p.mapping);
    } catch (e) { setPlan(null); setError(errorText(e)); }
    finally { setBusy(""); }
  };
  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = "";
    if (!f) return;
    setResult(null); setSent(false); setError(""); setView("all");
    if (/\.(xlsx|xls|numbers)$/i.test(f.name)) { setError("That's a spreadsheet file, not a CSV. In Excel or Google Sheets choose File → Download (or Save As) → CSV, then upload that."); return; }
    if (f.size > MAX_BYTES) { setError("This file is over 2 MB. Split it into smaller files."); return; }
    const text = await f.text();
    setFile({ name: f.name, text }); setMapping(null); setSeparate([]);
    await preview(text, null, unit, []);
  };
  const remap = (i: number, field: Field) => {
    if (!mapping || !file) return;
    // Each field can come from one column only: picking it here frees it elsewhere.
    const next = mapping.map((m, j) => (j === i ? field : field !== "ignore" && m === field ? "ignore" : m));
    setMapping(next); preview(file.text, next, unit);
  };
  const changeUnit = (u: "F" | "C") => { setUnit(u); if (file) preview(file.text, mapping, u); };
  const toggleSeparate = (line: number) => {
    if (!file) return;
    const next = separate.includes(line) ? separate.filter((l) => l !== line) : [...separate, line];
    setSeparate(next); preview(file.text, mapping, unit, next);
  };
  const run = async () => {
    if (!file || !mapping) return;
    setBusy("importing"); setError("");
    try {
      if (review) {
        const r = await api<Result>(`/api/cbt/admin/bars/csv-uploads/${review.id}/approve`, { method: "POST", body: JSON.stringify({ defaultUnit: unit, mapping, separate }) });
        setResult(r); setPlan(null); setFile(null); onImported();
      } else {
        await send("import-csv", file.text, { defaultUnit: unit, mapping: JSON.stringify(mapping), fileName: file.name, ...(separate.length ? { separate: JSON.stringify(separate) } : {}) });
        setSent(true); setPlan(null); setFile(null); onSubmitted?.();
      }
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(""); }
  };
  const downloadProblems = () => {
    if (!plan || !file) return;
    const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = file.text.replace(/^\uFEFF/, "").split(/\r?\n/);
    const bad = plan.rows.filter((r) => r.status === "error");
    const out = ["Row,Problem," + plan.headers.map(cell).join(","), ...bad.map((r) => `${r.line},${cell(r.errors.join("; "))},${lines[r.line - 1] ?? ""}`)].join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([out], { type: "text/csv" })); a.download = "bars-to-fix.csv"; a.click(); URL.revokeObjectURL(a.href);
  };

  const s = plan?.summary;
  const todo = s ? s.newBars + s.updatedBars + s.newReadings : 0;
  const shown = useMemo(() => (plan?.rows ?? []).filter((r) =>
    view === "all" || (view === "likely" ? !!r.likely : view === "changes" ? ["new", "update", "reading"].includes(r.status) : view === "fixed" ? r.fixes.length > 0 : r.status === "error" || r.warnings.length > 0)), [plan, view]);
  const counts = plan ? {
    all: plan.rows.length,
    likely: plan.rows.filter((r) => r.likely).length,
    changes: plan.rows.filter((r) => ["new", "update", "reading"].includes(r.status)).length,
    fixed: plan.rows.filter((r) => r.fixes.length).length,
    problems: plan.rows.filter((r) => r.status === "error" || r.warnings.length).length,
  } : null;
  const hasTemp = mapping?.includes("temperature");

  const discard = async () => {
    if (!review) return;
    if (!confirmDiscard) { setConfirmDiscard(true); return; }
    setBusy("importing"); setError("");
    try { await api(`/api/cbt/admin/bars/csv-uploads/${review.id}/discard`, { method: "POST", body: "{}" }); onSubmitted?.(); onClose(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(""); }
  };

  return <Card title={review ? "Review upload" : "Upload a spreadsheet"} action={<Button size="sm" variant="ghost" onClick={onClose}>Close</Button>}>
    <div className="tv-csv">
      {sent && <Message tone="ok">Sent for review. Nothing in the app changes until an owner opens it from the Bars page and approves it.</Message>}
      {result && <Message tone="ok">
        Imported {[result.newBars && plural(result.newBars, "new bar"), result.updatedBars && `${plural(result.updatedBars, "bar")} updated`, result.newReadings && plural(result.newReadings, "new reading")].filter(Boolean).join(", ") || "nothing new: everything in the file was already there"}.
        {result.skipped > 0 && ` ${plural(result.skipped, "row")} skipped.`} The app shows the changes within 5 minutes.
      </Message>}

      {review && !result && <p className="tv-body-sm tv-muted tv-flush"><strong>{review.fileName || "Spreadsheet"}</strong>, uploaded by {review.uploadedBy || "a staff member"} on {dateText(review.uploadedAt)}. Check the rows below, then approve to add them to the app. Nothing has changed yet.</p>}
      {!review && <div className="tv-csv__pick">
        <input id={inputId} type="file" accept=".csv,.tsv,.txt,text/csv,text/plain,.xlsx,.xls,.numbers" className="tv-upload__input" onChange={pick} disabled={!!busy} />
        <label htmlFor={inputId} className={`tv-btn tv-btn--${file ? "secondary" : "primary"} tv-btn--md`} aria-disabled={!!busy}><FileUp size={16} aria-hidden />{file ? "Choose a different file" : "Choose CSV file"}</label>
        <p className="tv-body-sm tv-muted">
          {file ? <>Reading <strong>{file.name}</strong>. Nothing changes in the app until an owner approves it.</>
            : <>Columns can be in any order and named however you like. Names, cities, temperatures and dates are tidied up, new bars are placed on the map from their address, and bars already in the app are matched instead of added twice. The upload waits for an owner to review and approve it. From Excel or Google Sheets: File → Download → CSV.</>}
        </p>
      </div>}

      {error && <Message>{error}</Message>}
      {busy === "reading" && <p className="tv-body-sm tv-muted" role="status">Reading the file and finding addresses on the map…</p>}

      {plan && mapping && s && <>
        <section className="tv-csv__section" aria-label="Columns">
          <h3 className="tv-csv__h">Columns</h3>
          <p className="tv-body-sm tv-muted tv-flush">Check each column was matched right. Change any that's wrong.</p>
          <div className="tv-csv__map">
            {plan.headers.map((h, i) => <Select key={`${h}-${i}`} label={h} value={mapping[i]} onChange={(e) => remap(i, e.target.value as Field)} disabled={!!busy}>
              {FIELDS.map(([f, l]) => <option key={f} value={f}>{l}</option>)}
            </Select>)}
          </div>
          {hasTemp && <div className="tv-csv__unit"><span className="tv-label">Temperatures with no unit are</span><Segmented label="Temperatures with no unit are" value={unit} onChange={changeUnit} options={[{ value: "F", label: "°F" }, { value: "C", label: "°C" }]} /></div>}
        </section>

        <section className="tv-csv__section" aria-label="What will change">
          <h3 className="tv-csv__h">What will change</h3>
          <ul className="tv-csv__summary">
            <li><strong>{s.newBars}</strong> new {s.newBars === 1 ? "bar" : "bars"}</li>
            <li><strong>{s.updatedBars}</strong> updated</li>
            <li><strong>{s.newReadings}</strong> new {s.newReadings === 1 ? "reading" : "readings"}</li>
            <li><strong>{s.duplicateReadings}</strong> already recorded</li>
            <li className={s.errors ? "tv-warn-text" : undefined}><strong>{s.errors}</strong> {s.errors === 1 ? "row needs" : "rows need"} fixing</li>
          </ul>
          {(s.likelyDuplicates ?? 0) > 0 && <p className="tv-body-sm tv-flush">{plural(s.likelyDuplicates!, "row looks", "rows look")} like {s.likelyDuplicates === 1 ? "a bar" : "bars"} already in the app under a slightly different name, so {s.likelyDuplicates === 1 ? "it's" : "they're"} matched instead of added twice. Check them under “Possible duplicates”.</p>}
          {s.fixed > 0 && <p className="tv-body-sm tv-muted tv-flush">Tidied {plural(s.fixed, "row")} (capitalization, spaces, units, dates). See “Tidied” below.</p>}
          {(s.pinned ?? 0) > 0 && <p className="tv-body-sm tv-flush">Placed {plural(s.pinned!, "bar")} on the map from {s.pinned === 1 ? "its address" : "their addresses"}. Check the matches in “Tidied” below.</p>}
          {(() => { const n = plan.rows.filter((r) => r.status === "new" && !r.reading).length; return n > 0 && <p className="tv-body-sm tv-warn-text tv-flush">{plural(n, "new bar")} {n === 1 ? "has" : "have"} no temperature. {n === 1 ? "It's" : "They're"} saved in Tenvo but won't show in the app until a temperature is logged. Look for “No temperature: not in app” below.</p>; })()}
          {s.notOnMap > 0 && <p className="tv-body-sm tv-warn-text tv-flush">{plural(s.notOnMap, "new bar")} still {s.notOnMap === 1 ? "has" : "have"} no map pin, so {s.notOnMap === 1 ? "it won't" : "they won't"} show on the map. See “Needs a look” below.</p>}
        </section>

        <div className="tv-chips" role="group" aria-label="Show rows">
          {([["all", "All rows"], ...(counts?.likely ? [["likely", "Possible duplicates"]] : []), ["changes", "Changes"], ["fixed", "Tidied"], ["problems", "Needs a look"]] as Array<[View, string]>).map(([k, l]) =>
            <Chip key={k} selected={view === k} count={counts?.[k]} onClick={() => setView(k)} aria-pressed={view === k}>{l}</Chip>)}
        </div>
        <div className="tv-csv__rows" role="table" aria-label="Rows in the file">
          {shown.length === 0 && <p className="tv-body-sm tv-muted tv-pad">No rows here.</p>}
          {shown.slice(0, 300).map((r) => {
            const flags = rowFlags(r);
            const worst = flags.find((x) => x.tone === "danger") ? "danger" : flags.find((x) => x.tone === "warning") ? "warning" : "";
            const hasNotes = r.errors.length > 0 || r.warnings.length > 0 || r.fixes.length > 0;
            const open = openRows.has(r.line);
            return <div key={r.line} className={`tv-csv__row${worst ? ` tv-csv__row--${worst}` : ""}`} role="row">
            <span className="tv-meta tv-faint" role="cell">Row {r.line}</span>
            <span role="cell"><Badge tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge></span>
            <span className="tv-csv__bar" role="cell"><strong>{r.bar.name || "—"}</strong>{r.bar.city && <span className="tv-muted"> · {r.bar.city}</span>}
              {r.changes.length > 0 && <span className="tv-muted"> · changes {r.changes.join(", ")}</span>}</span>
            <span role="cell" className="tv-csv__reading">{r.reading ? <>{r.reading.temperature}°{r.reading.unit} · {dateText(r.reading.measuredAt)}{r.reading.status === "duplicate" && <span className="tv-faint"> · already recorded</span>}</> : <span className="tv-faint">No reading</span>}</span>
            {(flags.length > 0 || hasNotes) && <div className="tv-csv__flags" role="cell">
              {flags.map((x) => <span key={x.label} className={`tv-csv__flag tv-csv__flag--${FLAG_TONE[x.tone]}`} title={x.detail} aria-label={`${x.label}: ${x.detail}`}>{x.label}</span>)}
              {hasNotes && <button type="button" className="tv-csv__more" onClick={() => toggleRow(r.line)} aria-expanded={open}>{open ? "Hide details" : "Details"}</button>}
            </div>}
            {r.likely && !open && <div className="tv-csv__decide" role="cell">
              {r.likely.inFile && <span className="tv-csv__note">In your file: {r.likely.inFile}</span>}
              <Button size="sm" variant="ghost" onClick={() => toggleSeparate(r.line)} disabled={!!busy}>{r.likely.separate ? `It's the same as ${r.likely.name}` : "It's a different bar"}</Button>
            </div>}
            {open && <ul className="tv-csv__notes" role="cell">
              {r.errors.map((m) => <li key={m} className="tv-csv__note tv-csv__note--error">{m}</li>)}
              {r.warnings.map((m) => <li key={m} className="tv-csv__note tv-csv__note--warn">{m}</li>)}
              {r.likely?.inFile && <li className="tv-csv__note">In your file: {r.likely.inFile}</li>}
              {r.likely && <li className="tv-csv__note"><Button size="sm" variant="ghost" onClick={() => toggleSeparate(r.line)} disabled={!!busy}>{r.likely.separate ? `It's the same as ${r.likely.name}` : "It's a different bar"}</Button></li>}
              {r.fixes.map((m) => <li key={m} className="tv-csv__note">{m}</li>)}
            </ul>}
          </div>; })}
          {shown.length > 300 && <p className="tv-body-sm tv-muted tv-pad">Showing the first 300 of {shown.length} rows. Everything is imported.</p>}
        </div>

        <div className="tv-form__actions tv-csv__actions">
          {s.errors > 0 && <Button onClick={downloadProblems}>Download rows to fix</Button>}
          {review && <Button variant={confirmDiscard ? "danger" : "ghost"} onClick={discard} disabled={!!busy}>{confirmDiscard ? "Yes, discard it" : "Discard upload"}</Button>}
          <Button variant="primary" onClick={run} disabled={!!busy || todo === 0}>
            {busy === "importing" ? (review ? "Publishing…" : "Sending…") : todo === 0 ? "Nothing new to import" : `${review ? "Approve and publish" : "Send for review:"} ${[s.newBars && plural(s.newBars, "new bar"), s.updatedBars && plural(s.updatedBars, "update"), s.newReadings && plural(s.newReadings, "reading")].filter(Boolean).join(", ")}`}
          </Button>
        </div>
        {s.errors > 0 && <p className="tv-body-sm tv-muted tv-flush">Rows that need fixing are skipped. Fix them in your sheet and upload it again: rows already imported won't be added twice.</p>}
      </>}
    </div>
  </Card>;
}
