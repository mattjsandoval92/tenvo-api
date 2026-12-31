/* Bars page: upload a spreadsheet of bars and readings. The server reads the CSV, matches the columns,
   tidies the values and matches bars already in the directory; this screen shows that plan and only
   saves when the owner presses Import. Re-uploading the same file adds nothing. */
import { useId, useMemo, useState, type ChangeEvent } from "react";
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
  reading: { temperature: number; unit: "F" | "C"; measuredAt: string | null; status: "new" | "duplicate" } | null;
  changes: string[]; fixes: string[]; warnings: string[]; errors: string[];
};
type Plan = {
  headers: string[]; mapping: Field[]; rows: Row[];
  summary: { rows: number; newBars: number; updatedBars: number; unchangedBars: number; newReadings: number; duplicateReadings: number; errors: number; fixed: number; notOnMap: number; pinned?: number };
};
type Result = { newBars: number; updatedBars: number; newReadings: number; skipped: number; rows: number };
type View = "all" | "changes" | "fixed" | "problems";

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

export function BarsCsvImport({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const inputId = useId();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [mapping, setMapping] = useState<Field[] | null>(null);
  const [unit, setUnit] = useState<"F" | "C">("F");
  const [busy, setBusy] = useState<"" | "reading" | "importing">("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [view, setView] = useState<View>("all");

  const preview = async (text: string, map: Field[] | null, u: "F" | "C") => {
    setBusy("reading"); setError("");
    try {
      const p = await send<Plan>("import-csv/preview", text, { defaultUnit: u, ...(map ? { mapping: JSON.stringify(map) } : {}) });
      setPlan(p); setMapping(p.mapping);
    } catch (e) { setPlan(null); setError(errorText(e)); }
    finally { setBusy(""); }
  };
  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = "";
    if (!f) return;
    setResult(null); setError(""); setView("all");
    if (/\.(xlsx|xls|numbers)$/i.test(f.name)) { setError("That's a spreadsheet file, not a CSV. In Excel or Google Sheets choose File → Download (or Save As) → CSV, then upload that."); return; }
    if (f.size > MAX_BYTES) { setError("This file is over 2 MB. Split it into smaller files."); return; }
    const text = await f.text();
    setFile({ name: f.name, text }); setMapping(null);
    await preview(text, null, unit);
  };
  const remap = (i: number, field: Field) => {
    if (!mapping || !file) return;
    // Each field can come from one column only: picking it here frees it elsewhere.
    const next = mapping.map((m, j) => (j === i ? field : field !== "ignore" && m === field ? "ignore" : m));
    setMapping(next); preview(file.text, next, unit);
  };
  const changeUnit = (u: "F" | "C") => { setUnit(u); if (file) preview(file.text, mapping, u); };
  const run = async () => {
    if (!file || !mapping) return;
    setBusy("importing"); setError("");
    try {
      const r = await send<Result>("import-csv", file.text, { defaultUnit: unit, mapping: JSON.stringify(mapping), fileName: file.name });
      setResult(r); setPlan(null); setFile(null); onImported();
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
    view === "all" || (view === "changes" ? ["new", "update", "reading"].includes(r.status) : view === "fixed" ? r.fixes.length > 0 : r.status === "error" || r.warnings.length > 0)), [plan, view]);
  const counts = plan ? {
    all: plan.rows.length,
    changes: plan.rows.filter((r) => ["new", "update", "reading"].includes(r.status)).length,
    fixed: plan.rows.filter((r) => r.fixes.length).length,
    problems: plan.rows.filter((r) => r.status === "error" || r.warnings.length).length,
  } : null;
  const hasTemp = mapping?.includes("temperature");

  return <Card title="Upload a spreadsheet" action={<Button size="sm" variant="ghost" onClick={onClose}>Close</Button>}>
    <div className="tv-csv">
      {result && <Message tone="ok">
        Imported {[result.newBars && plural(result.newBars, "new bar"), result.updatedBars && `${plural(result.updatedBars, "bar")} updated`, result.newReadings && plural(result.newReadings, "new reading")].filter(Boolean).join(", ") || "nothing new: everything in the file was already there"}.
        {result.skipped > 0 && ` ${plural(result.skipped, "row")} skipped.`} The app shows the changes within 5 minutes.
      </Message>}

      <div className="tv-csv__pick">
        <input id={inputId} type="file" accept=".csv,.tsv,.txt,text/csv,text/plain,.xlsx,.xls,.numbers" className="tv-upload__input" onChange={pick} disabled={!!busy} />
        <label htmlFor={inputId} className={`tv-btn tv-btn--${file ? "secondary" : "primary"} tv-btn--md`} aria-disabled={!!busy}><FileUp size={16} aria-hidden />{file ? "Choose a different file" : "Choose CSV file"}</label>
        <p className="tv-body-sm tv-muted">
          {file ? <>Reading <strong>{file.name}</strong>. Nothing is saved until you press Import.</>
            : <>Columns can be in any order and named however you like. Names, cities, temperatures and dates are tidied up, new bars are placed on the map from their address, and bars already in the app are matched instead of added twice. From Excel or Google Sheets: File → Download → CSV.</>}
        </p>
      </div>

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
          {s.fixed > 0 && <p className="tv-body-sm tv-muted tv-flush">Tidied {plural(s.fixed, "row")} (capitalization, spaces, units, dates). See “Tidied” below.</p>}
          {(s.pinned ?? 0) > 0 && <p className="tv-body-sm tv-flush">Placed {plural(s.pinned!, "bar")} on the map from {s.pinned === 1 ? "its address" : "their addresses"}. Check the matches in “Tidied” below.</p>}
          {s.notOnMap > 0 && <p className="tv-body-sm tv-warn-text tv-flush">{plural(s.notOnMap, "new bar")} still {s.notOnMap === 1 ? "has" : "have"} no map pin, so {s.notOnMap === 1 ? "it won't" : "they won't"} show on the map. See “Needs a look” below.</p>}
        </section>

        <div className="tv-chips" role="group" aria-label="Show rows">
          {([["all", "All rows"], ["changes", "Changes"], ["fixed", "Tidied"], ["problems", "Needs a look"]] as Array<[View, string]>).map(([k, l]) =>
            <Chip key={k} selected={view === k} count={counts?.[k]} onClick={() => setView(k)} aria-pressed={view === k}>{l}</Chip>)}
        </div>
        <div className="tv-csv__rows" role="table" aria-label="Rows in the file">
          {shown.length === 0 && <p className="tv-body-sm tv-muted tv-pad">No rows here.</p>}
          {shown.slice(0, 300).map((r) => <div key={r.line} className="tv-csv__row" role="row">
            <span className="tv-meta tv-faint" role="cell">Row {r.line}</span>
            <span role="cell"><Badge tone={STATUS[r.status][1]}>{STATUS[r.status][0]}</Badge></span>
            <span className="tv-csv__bar" role="cell"><strong>{r.bar.name || "—"}</strong>{r.bar.city && <span className="tv-muted"> · {r.bar.city}</span>}
              {r.changes.length > 0 && <span className="tv-muted"> · changes {r.changes.join(", ")}</span>}</span>
            <span role="cell" className="tv-csv__reading">{r.reading ? <>{r.reading.temperature}°{r.reading.unit} · {dateText(r.reading.measuredAt)}{r.reading.status === "duplicate" && <span className="tv-faint"> · already recorded</span>}</> : <span className="tv-faint">No reading</span>}</span>
            {(r.errors.length > 0 || r.warnings.length > 0 || r.fixes.length > 0) && <ul className="tv-csv__notes" role="cell">
              {r.errors.map((m) => <li key={m} className="tv-csv__note tv-csv__note--error">{m}</li>)}
              {r.warnings.map((m) => <li key={m} className="tv-csv__note tv-csv__note--warn">{m}</li>)}
              {r.fixes.map((m) => <li key={m} className="tv-csv__note">{m}</li>)}
            </ul>}
          </div>)}
          {shown.length > 300 && <p className="tv-body-sm tv-muted tv-pad">Showing the first 300 of {shown.length} rows. Everything is imported.</p>}
        </div>

        <div className="tv-form__actions tv-csv__actions">
          {s.errors > 0 && <Button onClick={downloadProblems}>Download rows to fix</Button>}
          <Button variant="primary" onClick={run} disabled={!!busy || todo === 0}>
            {busy === "importing" ? "Importing…" : todo === 0 ? "Nothing new to import" : `Import ${[s.newBars && plural(s.newBars, "new bar"), s.updatedBars && plural(s.updatedBars, "update"), s.newReadings && plural(s.newReadings, "reading")].filter(Boolean).join(", ")}`}
          </Button>
        </div>
        {s.errors > 0 && <p className="tv-body-sm tv-muted tv-flush">Rows that need fixing are skipped. Fix them in your sheet and upload it again: rows already imported won't be added twice.</p>}
      </>}
    </div>
  </Card>;
}
