/* v2 pages for memberships-and-rewards businesses: Memberships (plans and their benefits), Lookup &
   redeem, Points, and the Shift4 POS connection. Same API calls and confirmation steps as the old
   panels. One Points page serves both the Points place and the Members "Purchase points" tab. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { CreditCard, Plus, RefreshCw, ScanLine, Star, Store, UserSearch } from "lucide-react";
import { BrowserQRCodeReader, type IScannerControls } from "@zxing/browser";
import { api, type Session } from "../api";
import { Badge, BackLink, Button, Card, DataTable, EmptyState, Field, LoadingRows, Message, Money, Segmented, Select, errorText, type Column } from "./index";
import { MembersPage } from "./MembersPage";
import "./pages.css";

const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Never");
const words = (key: string) => key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());

/* ---------- Memberships (plans) ---------- */

type Benefit = { key: string; label: string; type: string; quantity?: number; period?: string; windowCap?: number; windowPeriod?: string; value?: string | number | boolean };
type Plan = { id: string; name: string; description: string | null; priceCents: number; billingCadence: "monthly" | "annual"; active: boolean; sortOrder: number; benefits: Benefit[] };
type Draft = Omit<Plan, "id" | "description"> & { description: string };
const PERIODS: Array<[string, string]> = [["day", "a day"], ["week", "a week"], ["month", "a month"], ["membership_period", "each billing period"]];
const periodWord = (p?: string) => PERIODS.find(([v]) => v === p)?.[1] ?? "";
const slug = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);
const benefitText = (b: Benefit) => b.type === "countable" ? `${b.quantity ?? 1} ${b.label} ${periodWord(b.period)}` : `${b.label}${b.value !== undefined && b.value !== "" ? `: ${b.value}` : ""}`;
const newDraft = (): Draft => ({ name: "", description: "", priceCents: 0, billingCadence: "monthly", active: true, sortOrder: 0, benefits: [] });

export function MembershipsPage() {
  const [plans, setPlans] = useState<Plan[]>();
  const [open, setOpen] = useState<string | "new" | null>(null);
  const [error, setError] = useState(""), [ok, setOk] = useState("");
  const load = () => api<{ plans: Plan[] }>("/api/admin/plans").then((r) => setPlans(r.plans)).catch((e) => setError(errorText(e)));
  useEffect(() => { load(); }, []);
  if (!plans) return error ? <Message>{error}</Message> : <LoadingRows label="Loading memberships" />;
  if (open) return <PlanEditor plan={open === "new" ? undefined : plans.find((p) => p.id === open)} onDone={(text) => { setOpen(null); setOk(text ?? ""); load(); }} />;
  const sorted = [...plans].sort((a, b) => Number(b.active) - Number(a.active) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  return <div className="tv-pg">
    {ok && <Message tone="ok">{ok}</Message>}
    <Card title="Memberships" action={<Button size="sm" variant="primary" icon={<Plus size={16} aria-hidden />} onClick={() => setOpen("new")}>Add membership</Button>}>
      {plans.length === 0 ? <EmptyState icon={<CreditCard size={28} aria-hidden />} title="No memberships yet" body="Add what members can buy, its price and what it includes." action={<Button variant="primary" onClick={() => setOpen("new")}>Add membership</Button>} />
        : <ul className="tv-pg-list">{sorted.map((p) => <li key={p.id}><button type="button" className="tv-pg-item tv-pg-item--top" onClick={() => setOpen(p.id)}>
          <span className="tv-pg-item__main"><strong>{p.name}</strong><span className="tv-pg-wrap">{p.benefits.length ? p.benefits.map(benefitText).join(" · ") : "No benefits yet"}</span></span>
          <span className="tv-pg-item__meta"><Money cents={p.priceCents} /> {p.billingCadence === "annual" ? "a year" : "a month"}</span>
          <span className="tv-pg-item__end">{p.active ? <Badge tone="success">On sale</Badge> : <Badge>Off</Badge>}</span>
        </button></li>)}</ul>}
    </Card>
  </div>;
}

function PlanEditor({ plan, onDone }: { plan?: Plan; onDone: (text?: string) => void }) {
  const [draft, setDraft] = useState<Draft>(plan ? { ...plan, description: plan.description ?? "" } : newDraft());
  const [price, setPrice] = useState(plan ? (plan.priceCents / 100).toFixed(2) : "");
  // Keys of benefits already saved are permanent identifiers in redemption history.
  const savedKeys = useRef(new Set((plan?.benefits ?? []).map((b) => b.key)));
  const [error, setError] = useState(""), [warning, setWarning] = useState<{ usedKeys: string[] }>(), [busy, setBusy] = useState(false);
  const setBenefit = (i: number, v: Partial<Benefit>) => setDraft({ ...draft, benefits: draft.benefits.map((b, j) => (j === i ? { ...b, ...v } : b)) });
  const addBenefit = (type: "countable" | "standing") => setDraft({ ...draft, benefits: [...draft.benefits, type === "countable" ? { key: "", label: "", type, quantity: 1, period: "month" } : { key: "", label: "", type: "standing", value: "" }] });
  async function save(event: FormEvent | null, confirmBenefitKeyChange = false) {
    event?.preventDefault();
    const cents = Math.round(Number(price) * 100);
    if (!Number.isFinite(cents) || cents < 0) { setError("Enter a price, like 15 or 15.00."); return; }
    const benefits = draft.benefits.map((b) => ({ ...b, key: b.key || slug(b.label) }));
    if (benefits.some((b) => !b.key || !b.label.trim())) { setError("Give every benefit a name."); return; }
    setBusy(true); setError("");
    try {
      await api(plan ? `/api/admin/plans/${plan.id}` : "/api/admin/plans", { method: plan ? "PATCH" : "POST", body: JSON.stringify({ ...draft, priceCents: cents, benefits, confirmBenefitKeyChange }) });
      onDone(plan ? "Membership saved." : "Membership added.");
    } catch (e: any) {
      if (e.payload?.warning) setWarning(e.payload.warning); else setError(errorText(e));
    } finally { setBusy(false); }
  }
  async function takeOffSale() {
    if (!plan || !confirm(`Take ${plan.name} off sale? Current members keep it and its history is kept.`)) return;
    setBusy(true); setError("");
    try { await api(`/api/admin/plans/${plan.id}`, { method: "DELETE" }); onDone("Taken off sale."); } catch (e) { setError(errorText(e)); setBusy(false); }
  }
  return <div className="tv-pg">
    <BackLink label="Memberships" onClick={() => onDone()} />
    <div className="tv-pg-head"><h2>{plan ? plan.name : "Add membership"}</h2>{plan && (plan.active ? <Badge tone="success">On sale</Badge> : <Badge>Off</Badge>)}</div>
    <form className="tv-pg" onSubmit={(e) => save(e)}>
      <Card title="Details"><div className="tv-pg-form">
        <Field label="Name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={120} />
        <Field label="Description" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} maxLength={500} help="Shown to members in the app." />
        <div className="tv-pg-grid2">
          <Field label="Price (USD)" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="15.00" required />
          <Select label="Billed" value={draft.billingCadence} onChange={(e) => setDraft({ ...draft, billingCadence: e.target.value as Draft["billingCadence"] })}><option value="monthly">Every month</option><option value="annual">Every year</option></Select>
        </div>
        {plan && !plan.active && <label className="tv-pg-check"><input type="checkbox" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />Put back on sale</label>}
      </div></Card>
      <Card title="What it includes" action={<div className="tv-pg-actions"><Button size="sm" icon={<Plus size={14} aria-hidden />} onClick={() => addBenefit("countable")}>Item with a limit</Button><Button size="sm" icon={<Plus size={14} aria-hidden />} onClick={() => addBenefit("standing")}>Perk</Button></div>}>
        {draft.benefits.length === 0 ? <p className="tv-pg-note tv-pg-pad">Add what members get: an item with a limit (like 2 free drinks a month) or a perk (like 10% off).</p>
          : <ul className="tv-pg-slots tv-pg-slots--top">{draft.benefits.map((b, i) => <li key={i}>
            <Field label={b.type === "countable" ? "Item" : "Perk"} value={b.label} onChange={(e) => setBenefit(i, { label: e.target.value })} maxLength={120} placeholder={b.type === "countable" ? "Free drink" : "Member discount"} help={savedKeys.current.has(b.key) ? `ID: ${b.key}` : undefined} />
            {b.type === "countable" ? <>
              <Field label="How many" type="number" min={1} value={b.quantity ?? 1} onChange={(e) => setBenefit(i, { quantity: Math.max(1, Number(e.target.value) || 1) })} />
              <Select label="Per" value={b.period} onChange={(e) => setBenefit(i, { period: e.target.value })}>{PERIODS.map(([v, l]) => <option key={v} value={v}>{l.replace(/^a /, "")}</option>)}</Select>
              <Field label="Most at once" type="number" min={1} value={b.windowCap ?? ""} onChange={(e) => setBenefit(i, { windowCap: e.target.value ? Number(e.target.value) : undefined })} help="Optional" />
            </> : <Field label="Value" value={String(b.value ?? "")} onChange={(e) => setBenefit(i, { value: e.target.value })} maxLength={500} placeholder="10%" />}
            <Button size="sm" variant="ghost" aria-label={`Remove ${b.label || "benefit"}`} onClick={() => setDraft({ ...draft, benefits: draft.benefits.filter((_, j) => j !== i) })}>Remove</Button>
          </li>)}</ul>}
      </Card>
      {warning && <div className="tv-pg-callout"><strong>Some benefits are already in use</strong><p>{warning.usedKeys.map(words).join(", ")} {warning.usedKeys.length === 1 ? "has" : "have"} been redeemed before. Changing or removing {warning.usedKeys.length === 1 ? "it" : "them"} keeps the old history under the old name.</p><div className="tv-pg-actions"><Button variant="primary" disabled={busy} onClick={() => save(null, true)}>Save anyway</Button><Button onClick={() => setWarning(undefined)}>Cancel</Button></div></div>}
      {error && <Message>{error}</Message>}
      <div className="tv-pg-actions"><Button type="submit" variant="primary" disabled={busy}>{busy ? "Saving…" : plan ? "Save membership" : "Add membership"}</Button><Button onClick={() => onDone()}>Cancel</Button></div>
    </form>
    {plan?.active && <div className="tv-pg-danger"><span>Taking it off sale stops new sign-ups. Current members keep it.</span><Button variant="danger" size="sm" disabled={busy} onClick={takeOffSale}>Take off sale</Button></div>}
  </div>;
}

/* ---------- Lookup & redeem ---------- */

type Lookup = { member: { name: string }; membership: { id: string; planName: string } | null; entitlements: { id: string; benefitKey: string; quantityRemaining: number }[] };
export function RedeemPage() {
  const [query, setQuery] = useState(""), [result, setResult] = useState<Lookup | null>(null);
  const [locations, setLocations] = useState<{ id: string; name: string }[]>(), [location, setLocation] = useState("");
  const [error, setError] = useState(""), [ok, setOk] = useState(""), [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ membershipId: string; benefitKey: string; locationId: string; idempotencyKey: string } | null>(null);
  const inFlight = useRef(false);
  useEffect(() => { api<{ locations: { id: string; name: string }[] }>("/api/staff/locations").then((d) => { setLocations(d.locations); setLocation(d.locations[0]?.id || ""); }).catch((e) => { setLocations([]); setError(errorText(e)); }); }, []);
  const fetchMember = () => api<Lookup>(`/api/staff/member-lookup?q=${encodeURIComponent(query.trim())}`);
  async function lookup(e?: FormEvent) {
    e?.preventDefault(); if (inFlight.current || !query.trim()) return;
    inFlight.current = true; setBusy(true); setError(""); setOk(""); setPending(null); setResult(null);
    try { setResult(await fetchMember()); } catch (err) { setError(errorText(err)); } finally { inFlight.current = false; setBusy(false); }
  }
  async function redeem() {
    if (!pending || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError("");
    try { await api("/api/staff/redeem", { method: "POST", body: JSON.stringify({ ...pending, quantity: 1, source: "manual" }) }); setOk(`${words(pending.benefitKey)} redeemed.`); setPending(null); setResult(await fetchMember()); }
    catch (err) { setError(errorText(err)); } finally { inFlight.current = false; setBusy(false); }
  }
  if (!locations) return <LoadingRows label="Loading" />;
  return <div className="tv-pg tv-pg--wide"><div className="tv-pg-split">
    <Card title="Find a member"><form className="tv-pg-form" onSubmit={lookup}>
      <Field label="Phone, email or pass ID" value={query} onChange={(e) => setQuery(e.target.value)} disabled={busy || !!pending} autoComplete="off" />
      {locations.length > 1 && <Select label="Location" value={location} onChange={(e) => setLocation(e.target.value)} disabled={busy || !!pending}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>}
      {locations.length === 0 && <p className="tv-pg-note">Add a location under Settings before redeeming.</p>}
      <div className="tv-pg-actions"><Button type="submit" variant="primary" disabled={busy || !!pending || !query.trim()}>{busy && !result ? "Looking up…" : "Look up"}</Button></div>
      {error && <Message>{error}</Message>}{ok && <Message tone="ok">{ok}</Message>}
    </form></Card>
    <Card title={result ? result.member.name : "Benefits"}>
      {!result ? <EmptyState icon={<UserSearch size={28} aria-hidden />} title="No member yet" body="Look someone up to see what they can redeem." />
        : <div className="tv-pg-form">
          <p className="tv-pg-note">{result.membership ? result.membership.planName : "No active membership."}</p>
          {result.entitlements.length === 0 ? <p className="tv-pg-note">Nothing to redeem right now.</p>
            : <ul className="tv-pg-list tv-pg-list--boxed">{result.entitlements.map((e) => <li key={e.id}><div className="tv-pg-item tv-pg-item--static">
              <span className="tv-pg-item__main"><strong>{words(e.benefitKey)}</strong><span>{e.quantityRemaining} left</span></span><span />
              <span className="tv-pg-item__end"><Button size="sm" disabled={busy || !!pending || !location || e.quantityRemaining < 1 || !result.membership} onClick={() => setPending({ membershipId: result.membership!.id, benefitKey: e.benefitKey, locationId: location, idempotencyKey: crypto.randomUUID() })}>Redeem</Button></span>
            </div></li>)}</ul>}
          {pending && <div className="tv-pg-callout tv-pg-callout--info"><strong>Redeem one {words(pending.benefitKey).toLowerCase()}?</strong><p>This takes one off {result.member.name}'s balance.</p><div className="tv-pg-actions"><Button variant="primary" disabled={busy} onClick={redeem}>{busy ? "Redeeming…" : "Confirm"}</Button><Button disabled={busy} onClick={() => setPending(null)}>Cancel</Button></div></div>}
        </div>}
    </Card>
  </div></div>;
}

/* ---------- Points ---------- */

type PointsMember = { id: string; name: string; email: string | null; phone: string | null; spendableBalance: number; lifetimeEarned: number };
type Reward = { id: string; name: string; points: number; available: boolean };
type PointsEntry = { id: string; delta: number; reason: string; created_at: string; reward_name?: string; rewardName?: string };
/** Which lookup a typed or scanned value is: a card scan, the 4-digit staff code, email, pass ID or phone. */
export function lookupKey(value: string): "qr" | "code" | "email" | "pass" | "phone" {
  if (value.startsWith("tenvo:")) return "qr";
  if (/^\d{4}$/.test(value)) return "code";
  if (value.includes("@")) return "email";
  if (value.toUpperCase().startsWith("PASS-")) return "pass";
  return "phone";
}
export function PointsPage({ session }: { session: Session }) {
  const [query, setQuery] = useState(""), [member, setMember] = useState<PointsMember | null>(null);
  const [rewards, setRewards] = useState<Reward[]>([]), [history, setHistory] = useState<PointsEntry[]>([]);
  const [locations, setLocations] = useState<{ id: string; name: string }[]>([]), [locationId, setLocationId] = useState("");
  const [pendingReward, setPendingReward] = useState<Reward | null>(null);
  const [adjusting, setAdjusting] = useState(false), [delta, setDelta] = useState(""), [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [ok, setOk] = useState("");
  const [scanning, setScanning] = useState(false);
  const [earn, setEarn] = useState<{ enabled: boolean; maxCents: number } | null>(null);
  const [total, setTotal] = useState(""), [check, setCheck] = useState("");
  const [lastEarn, setLastEarn] = useState<{ id: string; points: number } | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const camera = useRef<IScannerControls | null>(null), scanGen = useRef(0);
  const canAdjust = ["manager", "owner", "platform_admin"].includes(session.staff.role);
  useEffect(() => { api<{ locations: { id: string; name: string }[] }>("/api/staff/locations").then(({ locations: rows }) => { setLocations(rows); setLocationId(rows[0]?.id ?? ""); }).catch((e) => setError(errorText(e))); }, []);
  useEffect(() => () => stopCamera(), []);
  function stopCamera() {
    scanGen.current++; camera.current?.stop(); camera.current = null;
    (video.current?.srcObject as MediaStream | null)?.getTracks().forEach((t) => t.stop());
    setScanning(false);
  }
  async function scan() {
    if (busy) return; setError(""); setOk("");
    if (!navigator.mediaDevices?.getUserMedia) { setError("No camera here. Type the 4-digit staff code from the card instead."); return; }
    const gen = ++scanGen.current; setScanning(true);
    try {
      const c = await new BrowserQRCodeReader().decodeFromConstraints({ video: { facingMode: { ideal: "environment" } }, audio: false }, video.current!, (r) => {
        if (r && scanGen.current === gen) { stopCamera(); void find(r.getText()); }
      });
      if (gen !== scanGen.current) c.stop(); else camera.current = c;
    } catch { if (gen === scanGen.current) { stopCamera(); setError("Allow camera access in the browser, or type the 4-digit staff code."); } }
  }
  function nextGuest() {
    stopCamera(); setMember(null); setRewards([]); setHistory([]); setPendingReward(null); setAdjusting(false);
    setTotal(""); setCheck(""); setLastEarn(null);
    setQuery(""); setError(""); setOk(""); setTimeout(() => document.getElementById("points-find")?.focus(), 0);
  }
  async function loadMember(id: string) {
    const d = await api<{ member: PointsMember; rewards: Reward[]; history: PointsEntry[]; earn?: { enabled: boolean; maxCents: number } }>(`/api/admin/points/members/${id}`);
    setMember(d.member); setRewards(d.rewards); setHistory(d.history); setEarn(d.earn ?? null);
  }
  async function find(raw: string) {
    const v = raw.trim(); if (!v || busy) return;
    setBusy(true); setError(""); setOk(""); setPendingReward(null); setTotal(""); setCheck(""); setLastEarn(null);
    try {
      const r = await api<{ member: PointsMember }>(`/api/admin/points/lookup?${lookupKey(v)}=${encodeURIComponent(v)}`);
      await loadMember(r.member.id);
      // A scanned card fills the box with its long code; clear it so the next scan starts fresh.
      if (lookupKey(v) === "qr") setQuery("");
      // Next step at the register is the check total, when staff add points here.
      setTimeout(() => document.getElementById("points-total")?.focus(), 0);
    } catch (err) { setMember(null); setRewards([]); setHistory([]); setError(errorText(err)); } finally { setBusy(false); }
  }
  function lookup(e: FormEvent) { e.preventDefault(); void find(query); }
  async function redeem() {
    if (!member || !pendingReward || !locationId || busy) return;
    setBusy(true); setError("");
    try { await api("/api/admin/points/redeem", { method: "POST", body: JSON.stringify({ memberId: member.id, rewardId: pendingReward.id, locationId, idempotencyKey: crypto.randomUUID() }) }); setOk(`${pendingReward.name} redeemed.`); setPendingReward(null); await loadMember(member.id); }
    catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  const totalCents = /^\d{1,5}(\.\d{0,2})?$/.test(total.trim()) ? Math.round(Number(total.trim()) * 100) : NaN;
  const earnPoints = Number.isFinite(totalCents) ? Math.floor(totalCents / 100) : 0;
  async function addPoints(e: FormEvent) {
    e.preventDefault(); if (!member || busy) return;
    if (!Number.isFinite(totalCents) || totalCents < 100) { setError("Enter the check total, like 24.50."); return; }
    setBusy(true); setError(""); setOk(""); setLastEarn(null);
    try {
      const r = await api<{ id: string; points: number }>(`/api/admin/points/members/${member.id}/earn`, { method: "POST", body: JSON.stringify({ amountCents: totalCents, check: check.trim() || undefined, idempotencyKey: crypto.randomUUID() }) });
      setOk(`Added ${r.points.toLocaleString()} points for ${member.name}.`); setLastEarn({ id: r.id, points: r.points }); setTotal(""); setCheck("");
      await loadMember(member.id);
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  async function undoEarn() {
    if (!member || !lastEarn || busy) return;
    setBusy(true); setError("");
    try { await api(`/api/admin/points/earns/${lastEarn.id}/undo`, { method: "POST", body: "{}" }); setOk(`Took back ${lastEarn.points.toLocaleString()} points.`); setLastEarn(null); await loadMember(member.id); }
    catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  async function adjust(e: FormEvent) {
    e.preventDefault(); if (!member || busy) return;
    const amount = Number(delta);
    if (!Number.isInteger(amount) || amount === 0) { setError("Enter a whole number of points, like 50 or -20."); return; }
    setBusy(true); setError("");
    try { await api(`/api/admin/points/members/${member.id}/adjustments`, { method: "POST", body: JSON.stringify({ delta: amount, reason: reason.trim(), idempotencyKey: crypto.randomUUID(), confirm: true }) }); setOk(`${amount > 0 ? "Added" : "Took off"} ${Math.abs(amount)} points.`); setAdjusting(false); setDelta(""); setReason(""); await loadMember(member.id); }
    catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  const columns: Column<PointsEntry>[] = [
    { key: "what", label: "What", primary: true, render: (h) => h.rewardName || h.reward_name || (h.reason === "register" ? "Added at the register" : h.reason === "register_undone" ? "Added at the register, undone" : words(h.reason)) },
    { key: "when", label: "When", render: (h) => when(h.created_at) },
    { key: "pts", label: "Points", numeric: true, render: (h) => <span className={h.delta >= 0 ? "tv-pg-pos" : undefined}>{h.delta > 0 ? "+" : ""}{h.delta.toLocaleString()}</span> },
  ];
  return <div className="tv-pg tv-pg--wide">
    <Card title="Find a member"><form className="tv-pg-form tv-pg-inline tv-pg-inline--scan" onSubmit={lookup}>
      <Field id="points-find" label="Staff code, phone or email" help="Or scan the guest's card. A USB or Bluetooth scanner can type straight into this box." value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" autoFocus required />
      <Button type="submit" variant="primary" disabled={busy}>{busy && !member ? "Looking up…" : "Look up"}</Button>
      <Button type="button" onClick={scanning ? stopCamera : scan} disabled={busy}><ScanLine size={16} aria-hidden />{scanning ? "Stop camera" : "Scan card"}</Button>
    </form>
    <video ref={video} muted playsInline className="tv-pg-camera" hidden={!scanning} aria-label="Camera for scanning a member card" /></Card>
    {error && <Message>{error}</Message>}{ok && <div className="tv-pg-done"><Message tone="ok">{ok}</Message>{lastEarn && <Button onClick={undoEarn} disabled={busy}>Undo</Button>}<Button variant="primary" onClick={nextGuest}>Next guest</Button></div>}
    {!member ? <Card><EmptyState icon={<Star size={28} aria-hidden />} title="No member yet" body="Look someone up to see their points and rewards." /></Card> : <>
      <div className="tv-pg-head"><div><h2>{member.name}</h2><p className="tv-pg-sub">{member.email || member.phone || "Member"}</p></div>{canAdjust && !adjusting && <Button onClick={() => setAdjusting(true)}>Adjust balance</Button>}</div>
      <div className="tv-pg-stats"><div><span>Points to spend</span><strong>{member.spendableBalance.toLocaleString()}</strong></div><div><span>Earned all time</span><strong>{member.lifetimeEarned.toLocaleString()}</strong></div></div>
      {adjusting && <Card title="Adjust balance"><form className="tv-pg-form" onSubmit={adjust}>
        <div className="tv-pg-grid2"><Field label="Points (use − to take off)" inputMode="numeric" value={delta} onChange={(e) => setDelta(e.target.value.replace(/[^0-9-]/g, ""))} required /><Field label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={240} required /></div>
        <p className="tv-pg-note">Recorded with your name and the reason.</p>
        <div className="tv-pg-actions"><Button type="submit" variant="primary" disabled={busy || !delta || reason.trim().length < 3}>Confirm adjustment</Button><Button onClick={() => setAdjusting(false)} disabled={busy}>Cancel</Button></div>
      </form></Card>}
      {earn?.enabled && <Card title="Add points"><form className="tv-pg-form tv-pg-inline tv-pg-inline--earn" onSubmit={addPoints}>
        <Field id="points-total" label="Check total ($)" help={`Before tax and tip. 1 point per $1, up to $${(earn.maxCents / 100).toLocaleString()}.`} inputMode="decimal" placeholder="24.50" value={total} onChange={(e) => setTotal(e.target.value.replace(/[^0-9.]/g, ""))} autoComplete="off" required />
        <Field label="Check # (optional)" help="Stops the same check earning twice." value={check} onChange={(e) => setCheck(e.target.value)} maxLength={21} autoComplete="off" />
        <Button type="submit" variant="primary" disabled={busy || earnPoints < 1}>{earnPoints >= 1 ? `Add ${earnPoints.toLocaleString()} points` : "Add points"}</Button>
      </form></Card>}
      <Card title="Rewards" action={locations.length > 1 ? <span className="tv-pg-toolbar__end"><Select label="Location" value={locationId} onChange={(e) => setLocationId(e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></span> : undefined}>
        {rewards.length === 0 ? <p className="tv-pg-note tv-pg-pad">No rewards set up yet.</p>
          : <ul className="tv-pg-list">{[...rewards].sort((a, b) => Number(b.available) - Number(a.available)).map((r) => <li key={r.id}><div className="tv-pg-item tv-pg-item--static">
            <span className="tv-pg-item__main"><strong>{r.name}</strong><span>{r.points.toLocaleString()} points</span></span>{r.available ? <Badge tone="success">Ready now</Badge> : <span />}
            <span className="tv-pg-item__end"><Button size="sm" variant={r.available ? "primary" : "secondary"} disabled={!r.available || !locationId || busy} onClick={() => setPendingReward(r)}>{r.available ? "Redeem" : "Not enough points"}</Button></span>
          </div></li>)}</ul>}
        {pendingReward && <div className="tv-pg-callout tv-pg-callout--info tv-pg-pad"><strong>Redeem {pendingReward.name}?</strong><p>Spends {pendingReward.points.toLocaleString()} of {member.name}'s points{locations.length > 1 ? ` at ${locations.find((l) => l.id === locationId)?.name}` : ""}.</p><div className="tv-pg-actions"><Button variant="primary" onClick={redeem} disabled={busy}>{busy ? "Redeeming…" : "Confirm"}</Button><Button onClick={() => setPendingReward(null)} disabled={busy}>Cancel</Button></div></div>}
      </Card>
      <Card title="History">{history.length === 0 ? <p className="tv-pg-note tv-pg-pad">No points activity yet.</p> : <div className="tv-pg-table"><DataTable columns={columns} rows={history} rowKey={(h) => h.id} /></div>}</Card>
    </>}
  </div>;
}

/** Members for a points business: the shared Members page, plus a tab to look up and change points. */
export function MembersWithPoints({ session, role, benefits }: { session: Session; role: string; benefits: boolean }) {
  const [tab, setTab] = useState<"members" | "points">("members");
  return <div className="tv-pg tv-pg--wide">
    {role !== "staff" && <div className="tv-pg-tabs"><Segmented label="Members view" value={tab} onChange={(v) => setTab(v as "members" | "points")} options={[{ value: "members", label: "Members" }, { value: "points", label: "Purchase points" }]} /></div>}
    {tab === "members" ? <MembersPage role={role} club={false} benefits={benefits} /> : <PointsPage session={session} />}
  </div>;
}

/* ---------- POS connection (Shift4 / SkyTab) ---------- */

type Pos = {
  enabled: boolean; credentialsConfigured: boolean;
  connections: { store_id: string; enabled: boolean; installed: boolean; certified: boolean; last_success_at: string | null; last_error: string | null }[];
  events: { id: string; store_id: string; operation: string; outcome: string; code: string | null; earned_units: string | null; spent_units: string | null; created_at: string }[];
};
export function PosPage() {
  const [data, setData] = useState<Pos>(), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  async function refresh() { setBusy(true); setError(""); try { setData(await api<Pos>("/api/admin/integrations/shift4")); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } }
  useEffect(() => { void refresh(); }, []);
  if (!data) return error ? <Message>{error}</Message> : <LoadingRows label="Loading POS connection" />;
  const receiving = data.enabled && data.credentialsConfigured;
  const columns: Column<Pos["events"][number]>[] = [
    { key: "when", label: "When", render: (e) => when(e.created_at) },
    { key: "store", label: "Location", render: (e) => e.store_id },
    { key: "op", label: "Request", primary: true, render: (e) => words(e.operation) },
    { key: "outcome", label: "Result", render: (e) => e.outcome === "failed" ? <Badge tone="danger">Failed{e.code ? ` (${e.code})` : ""}</Badge> : <Badge tone={e.outcome === "applied" ? "success" : "neutral"}>{e.outcome === "applied" ? "Applied" : "Accepted, no change"}</Badge> },
    { key: "earned", label: "Earned", numeric: true, render: (e) => e.earned_units ?? "—" },
    { key: "spent", label: "Spent", numeric: true, render: (e) => e.spent_units ?? "—" },
  ];
  return <div className="tv-pg tv-pg--wide">
    <div className="tv-pg-head"><div><h2>SkyTab (Shift4)</h2><p className="tv-pg-sub">Members earn 1 point per eligible dollar paid at the register. Membership benefits and discounts stay separate.</p></div>
      <Button icon={<RefreshCw size={16} aria-hidden />} onClick={refresh} disabled={busy}>{busy ? "Checking…" : "Refresh"}</Button></div>
    {error && <Message>{error}</Message>}
    <div className={`tv-pg-callout ${receiving ? "tv-pg-callout--ok" : ""}`}><strong>{receiving ? "Tenvo is ready to receive purchases" : "The live connection is off"}</strong><p>Each location also has to be installed and certified in SkyTab before it sends purchases.</p></div>
    <Card title="Locations">
      {data.connections.length === 0 ? <EmptyState icon={<Store size={28} aria-hidden />} title="No SkyTab locations yet" body="Waiting on Shift4 access and the location IDs. No purchases are coming in." />
        : <ul className="tv-pg-list">{data.connections.map((c) => { const ready = receiving && c.enabled && c.installed && c.certified; return <li key={c.store_id}><div className="tv-pg-item tv-pg-item--static tv-pg-item--top">
          <span className="tv-pg-item__main"><strong>{c.store_id}</strong><span>Installed: {c.installed ? "yes" : "no"} · Certified: {c.certified ? "yes" : "no"} · Last purchase: {when(c.last_success_at)}</span>{c.last_error && <span className="tv-pg-wrap tv-pg-err">{c.last_error}</span>}</span><span />
          <span className="tv-pg-item__end">{ready ? <Badge tone="success">Receiving</Badge> : <Badge>Not active</Badge>}</span>
        </div></li>; })}</ul>}
    </Card>
    <Card title="Recent requests" action={<span className="tv-pg-note">Latest 50. A failed request never changes a balance.</span>}>
      {data.events.length === 0 ? <p className="tv-pg-note tv-pg-pad">No requests yet.</p> : <div className="tv-pg-table"><DataTable columns={columns} rows={data.events} rowKey={(e) => e.id} /></div>}
    </Card>
  </div>;
}
