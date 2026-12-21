/* Rewards & join: the owner sets what points buy and gets the QR guests scan to join.
   Saving sends the whole list; rewards taken off the list are switched off on the server, not
   deleted, so past redemptions keep their names. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Copy, Download, ExternalLink, Gift, Plus, Printer, Trash2 } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { api } from "../api";
import { Badge, Button, Card, EmptyState, Field, LoadingRows, Message, errorText } from "./index";
import { PrintKit, type PrintBrand, type PrintKind } from "./PrintKit";
import "./pages.css";

type Reward = { id?: string; name: string; description: string | null; points: number; active: boolean };
type Row = { key: string; id?: string; name: string; description: string; points: string; active: boolean };
type Loaded = { rewards: Reward[]; starter: boolean; joinUrl: string | null; pointsPerDollar: number; wallet?: { apple: boolean; google: boolean }; business?: { name: string; brand: PrintBrand } | null; earnByHand?: boolean };

let seq = 0;
const toRow = (r: Reward): Row => ({ key: `r${seq++}`, id: r.id, name: r.name, description: r.description ?? "", points: String(r.points), active: r.active });
const blank = (): Row => ({ key: `r${seq++}`, name: "", description: "", points: "", active: true });

export function RewardsSetupPage() {
  const [data, setData] = useState<Loaded>();
  const [rows, setRows] = useState<Row[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [ok, setOk] = useState("");
  const qrRef = useRef<HTMLDivElement>(null);
  const [printing, setPrinting] = useState<PrintKind | null>(null);

  const load = () => api<Loaded>("/api/admin/loyalty/rewards")
    .then((d) => { setData(d); setRows(d.rewards.map(toRow)); setDirty(false); })
    .catch((e) => setError(errorText(e)));
  useEffect(() => { load(); }, []);

  const edit = (key: string, patch: Partial<Row>) => { setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r))); setDirty(true); setOk(""); };
  const move = (index: number, by: number) => { setRows((rs) => { const next = [...rs]; const [row] = next.splice(index, 1); next.splice(index + by, 0, row); return next; }); setDirty(true); };
  const remove = (key: string) => { setRows((rs) => rs.filter((r) => r.key !== key)); setDirty(true); };

  async function save(e: FormEvent) {
    e.preventDefault(); if (busy) return;
    const bad = rows.find((r) => !r.name.trim() || !/^\d+$/.test(r.points) || Number(r.points) < 1);
    if (bad) { setError(`Give "${bad.name.trim() || "each reward"}" a name and whole-number points.`); return; }
    setBusy(true); setError(""); setOk("");
    try {
      const body = { rewards: rows.map((r) => ({ id: r.id, name: r.name.trim(), description: r.description.trim() || null, points: Number(r.points), active: r.active })) };
      const saved = await api<{ rewards: Reward[]; starter: boolean }>("/api/admin/loyalty/rewards", { method: "PUT", body: JSON.stringify(body) });
      // Rows the owner took off come back switched off; hide them unless they are still in the list.
      const keptIds = new Set(body.rewards.map((r) => r.id).filter(Boolean));
      const shown = saved.rewards.filter((r) => r.active || keptIds.has(r.id));
      setRows(shown.map(toRow)); setData((d) => d && { ...d, rewards: saved.rewards, starter: saved.starter }); setDirty(false);
      setOk("Rewards saved. Guests and staff see them now.");
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }

  function downloadQr() {
    const svg = qrRef.current?.querySelector("svg"); if (!svg) return;
    const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "join-rewards-qr.svg"; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  if (!data) return error ? <Message>{error}</Message> : <LoadingRows label="Loading rewards" />;

  return <div className="tv-pg tv-pg--wide">
    {printing && data.joinUrl && data.business && <PrintKit business={data.business} joinUrl={data.joinUrl} pointsPerDollar={data.pointsPerDollar}
      rewards={data.rewards} earnByHand={data.earnByHand} initial={printing} onClose={() => setPrinting(null)} />}
    {error && <Message>{error}</Message>}{ok && <Message tone="ok">{ok}</Message>}
    <Card title="Rewards" action={<Button size="sm" icon={<Plus size={16} aria-hidden />} onClick={() => { setRows((rs) => [...rs, blank()]); setDirty(true); }}>Add reward</Button>}>
      <form className="tv-pg-form tv-pg-pad" onSubmit={save}>
        <p className="tv-pg-note">Members earn {data.pointsPerDollar} point per $1. Set what points buy, cheapest first works best.{data.starter ? " These are the starter rewards; save to make them yours." : ""}</p>
        {rows.length === 0
          ? <EmptyState icon={<Gift size={28} aria-hidden />} title="No rewards yet" body="Add a few, like a free drink at 100 points." action={<Button variant="primary" onClick={() => { setRows([blank()]); setDirty(true); }}>Add reward</Button>} />
          : <ul className="tv-pg-list tv-rw-list">{rows.map((r, i) => <li key={r.key} className="tv-rw-row" data-testid="reward-row">
            <div className="tv-rw-fields">
              <Field label="Reward" value={r.name} maxLength={60} placeholder="Free pint" onChange={(e) => edit(r.key, { name: e.target.value })} required />
              <Field label="Points" inputMode="numeric" value={r.points} placeholder="100" onChange={(e) => edit(r.key, { points: e.target.value.replace(/\D/g, "") })} required />
              <Field label="Note (optional)" value={r.description} maxLength={160} placeholder="Draft beers only" onChange={(e) => edit(r.key, { description: e.target.value })} />
            </div>
            <div className="tv-rw-tools">
              <label className="tv-rw-toggle"><input type="checkbox" checked={r.active} onChange={(e) => edit(r.key, { active: e.target.checked })} /> {r.active ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>}</label>
              <Button size="sm" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} icon={<ArrowUp size={16} aria-hidden />} />
              <Button size="sm" variant="ghost" aria-label="Move down" disabled={i === rows.length - 1} onClick={() => move(i, 1)} icon={<ArrowDown size={16} aria-hidden />} />
              <Button size="sm" variant="ghost" aria-label={`Remove ${r.name || "reward"}`} onClick={() => remove(r.key)} icon={<Trash2 size={16} aria-hidden />} />
            </div>
          </li>)}</ul>}
        <div className="tv-pg-actions">
          <Button type="submit" variant="primary" disabled={busy || !dirty}>{busy ? "Saving…" : "Save rewards"}</Button>
          {dirty && <Button onClick={() => { setRows(data.rewards.filter((r) => r.active || !data.starter).map(toRow)); setDirty(false); }} disabled={busy}>Undo changes</Button>}
        </div>
      </form>
    </Card>

    <Card title="Join QR">
      {data.joinUrl
        ? <div className="tv-rw-join tv-pg-pad">
          <div className="tv-rw-qr" ref={qrRef}><QRCodeSVG value={data.joinUrl} size={180} level="M" marginSize={2} title="Scan to join rewards" /></div>
          <div className="tv-rw-joininfo">
            <p className="tv-pg-note">Put this on tables, the bar and receipts. Guests scan it, get a text code, and get a member card staff can scan.</p>
            <p className="tv-rw-url">{data.joinUrl}</p>
            <div className="tv-pg-actions">
              <Button size="sm" icon={<Copy size={16} aria-hidden />} onClick={() => navigator.clipboard.writeText(data.joinUrl!).then(() => setOk("Link copied."))}>Copy link</Button>
              <Button size="sm" icon={<Download size={16} aria-hidden />} onClick={downloadQr}>Download QR</Button>
              <a className="tv-btn tv-btn--secondary tv-btn--sm" href={data.joinUrl} target="_blank" rel="noreferrer"><ExternalLink size={16} aria-hidden />Open join page</a>
            </div>
            {data.business && <div className="tv-pg-actions">
              <Button size="sm" variant="primary" icon={<Printer size={16} aria-hidden />} onClick={() => setPrinting("sign")}>Print counter sign</Button>
              <Button size="sm" icon={<Printer size={16} aria-hidden />} onClick={() => setPrinting("card")}>Print staff card</Button>
            </div>}
          </div>
        </div>
        : <p className="tv-pg-note tv-pg-pad">The join link needs the app address set on the server (APP_BASE_URL).</p>}
    </Card>

    <Card title="Wallet cards">
      <div className="tv-pg-pad tv-rw-wallet">
        <p className="tv-pg-note">After joining, guests can add their card to their phone's wallet. The points on it update when they earn or redeem.</p>
        <ul>
          <li><span>Apple Wallet</span>{data.wallet?.apple ? <Badge tone="success">On</Badge> : <Badge>Not set up</Badge>}</li>
          <li><span>Google Wallet</span>{data.wallet?.google ? <Badge tone="success">On</Badge> : <Badge>Not set up</Badge>}</li>
        </ul>
        {!(data.wallet?.apple && data.wallet?.google) && <p className="tv-pg-note">Tenvo sets these up once for every business. Until then, guests keep the card on the join page.</p>}
      </div>
    </Card>
  </div>;
}
