/* v2 Reports and Catalog. Reports runs the same server reports with readable column names, money in
   <Money>, and IDs hidden. Catalog shows menu items by category instead of raw records. */
import { useEffect, useMemo, useState } from "react";
import { BarChart3, Download, PackageOpen } from "lucide-react";
import { api } from "../api";
import { Badge, Button, Card, DataTable, EmptyState, Field, Money, type Column, Select, LoadingRows, Message } from "./index";
import "./pages.css";

type Row = Record<string, any>;

// "Redemption cost" is left out: the server reports its cost as 0 for every benefit.
const REPORTS: Array<[string, string, string]> = [
  ["active-memberships", "Active memberships", "Memberships active on each day."],
  ["membership-changes", "New and cancelled", "Memberships started and cancelled each day."],
  ["revenue-by-plan", "Revenue by plan", "Paid memberships and what they bring in, by plan."],
  ["visits-by-location", "Visits by location", "Member visits at each location."],
  ["redemptions-by-benefit", "Redemptions by benefit", "How often each benefit was used."],
  ["at-risk-members", "Members at risk", "Members who haven't visited in a while."],
];
const LABELS: Record<string, string> = {
  period: "Day", active_memberships: "Active", new_memberships: "Started", churned_memberships: "Cancelled",
  benefit_key: "Benefit", redemption_count: "Times used", quantity: "Quantity", location_name: "Location", visits: "Visits",
  plan_name: "Plan", membership_count: "Memberships", revenue_cents: "Revenue",
};
const label = (k: string) => LABELS[k] ?? (k.replace(/_cents$/, "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));
const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v);
const day = (d: Date) => d.toISOString().slice(0, 10);

export function ReportsPage() {
  const [report, setReport] = useState("active-memberships");
  const [start, setStart] = useState(day(new Date(Date.now() - 30 * 86400000)));
  const [end, setEnd] = useState(day(new Date()));
  const [rows, setRows] = useState<Row[]>();
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const query = `start=${encodeURIComponent(`${start}T00:00:00.000Z`)}&end=${encodeURIComponent(`${end}T23:59:59.999Z`)}`;
  async function run() {
    if (start > end) { setError("The start date is after the end date."); return; }
    setBusy(true); setError("");
    try { setRows((await api<{ rows: Row[] }>(`/api/admin/reports/${report}?${query}`)).rows); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  useEffect(() => { run(); /* first load and when the report changes */ }, [report]); // eslint-disable-line react-hooks/exhaustive-deps
  const columns = useMemo<Column<Row>[]>(() => {
    if (!rows?.length) return [];
    return Object.keys(rows[0]).filter((k) => !/(^|_)id$/.test(k)).map((k) => ({
      key: k, label: label(k), primary: k === Object.keys(rows[0]).find((x) => !/(^|_)id$/.test(x)),
      numeric: typeof rows[0][k] === "number",
      render: (r: Row) => k.endsWith("_cents") ? <Money cents={Number(r[k] ?? 0)} />
        : isDate(r[k]) ? new Date(`${String(r[k]).slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
        : typeof r[k] === "number" ? r[k].toLocaleString() : String(r[k] ?? "—"),
    }));
  }, [rows]);
  const info = REPORTS.find(([v]) => v === report);
  return <div className="tv-pg tv-pg--wide">
    <div className="tv-pg-toolbar">
      <Select label="Report" value={report} onChange={(e) => setReport(e.target.value)}>{REPORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
      <Field label="From" type="date" value={start} max={end} onChange={(e) => setStart(e.target.value)} />
      <Field label="To" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
      <Button variant="primary" disabled={busy} onClick={run}>{busy ? "Running…" : "Update"}</Button>
      <a className="tv-btn tv-btn--secondary tv-btn--md tv-pg-linkbtn" href={`/api/admin/reports/${report}?${query}&format=csv`}><Download size={16} aria-hidden />Export CSV</a>
    </div>
    {error && <Message>{error}</Message>}
    <Card title={info?.[1]} action={<span className="tv-pg-note">{info?.[2]}</span>}>
      {!rows ? <LoadingRows label="Running report" />
        : rows.length === 0 ? <EmptyState icon={<BarChart3 size={28} aria-hidden />} title="Nothing in this date range" body="Try a longer range, or check back once members have been active." />
        : <div className="tv-pg-table"><DataTable columns={columns} rows={rows} rowKey={(r) => JSON.stringify(r)} /></div>}
    </Card>
  </div>;
}

export function CatalogPage() {
  const [items, setItems] = useState<Row[]>();
  const [error, setError] = useState("");
  useEffect(() => { api<{ items: Row[] }>("/api/admin/catalog").then((d) => setItems(d.items)).catch((e) => setError((e as Error).message)); }, []);
  if (!items) return error ? <Message>{error}</Message> : <LoadingRows label="Loading menu" />;
  if (!items.length) return <div className="tv-pg"><Card><EmptyState icon={<PackageOpen size={28} aria-hidden />} title="No menu items yet" body="Items on your menu show here and in the member app's menu. Ask Tenvo to load your menu." /></Card></div>;
  const groups = [...new Set(items.map((i) => i.category || "general"))];
  return <div className="tv-pg">
    {groups.map((g) => <Card key={g} title={g === "general" ? "Menu" : g.charAt(0).toUpperCase() + g.slice(1)}>
      <ul className="tv-pg-list">{items.filter((i) => (i.category || "general") === g).map((i) => <li key={i.id}><div className="tv-pg-item tv-pg-item--static">
        <span className="tv-pg-item__main"><strong>{i.name}</strong>{i.description && <span>{i.description}</span>}</span>
        <span className="tv-pg-item__meta">{i.featured ? "Featured" : ""}</span>
        <span className="tv-pg-item__end tv-pg-price"><Money cents={i.priceCents ?? 0} />{i.status !== "active" && <Badge>Hidden</Badge>}</span>
      </div></li>)}</ul>
    </Card>)}
  </div>;
}
