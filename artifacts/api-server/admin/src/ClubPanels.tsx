import { useEffect, useRef, useState, type FormEvent } from "react";
import { BrowserQRCodeReader, type IScannerControls } from "@zxing/browser";
import { api } from "./api";

type Ev = { id: string; title: string; startAt: string; endAt: string; locationId?: string | null };
type Lookup = { member: { id: string; name: string }; membership: { id: string; tier: string; status: string; currentPeriodEnd: string; cancelAtPeriodEnd: boolean } | null; eligible: boolean; alreadyCheckedIn: boolean };
const msg = (e: unknown) => { const m = (e as Error).message; return /429|rate|too many/i.test(m) ? "Too many attempts. Wait a moment and try again." : m; };

export function AttendancePanel() {
  const [events, setEvents] = useState<Ev[]>([]);
  const [eventId, setEventId] = useState("");
  const [kind, setKind] = useState<"code" | "qrToken" | "phone">("code");
  const [value, setValue] = useState("");
  const [result, setResult] = useState<Lookup>();
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const controls = useRef<IScannerControls | null>(null);
  const gen = useRef(0);
  const eventRef = useRef("");
  eventRef.current = eventId;

  useEffect(() => { api<{ events: Ev[] }>("/api/staff/club/events").then((d) => { setEvents(d.events); if (d.events[0]) setEventId(d.events[0].id); }).catch((c) => setError(msg(c))); }, []);
  const stop = () => { gen.current++; controls.current?.stop(); controls.current = null; const s = video.current?.srcObject as MediaStream | null; s?.getTracks().forEach((t) => t.stop()); if (video.current) video.current.srcObject = null; setScanning(false); };
  useEffect(() => stop, []);

  async function lookup(k: string, v: string) {
    setBusy(true); setError(""); setDone(""); setResult(undefined);
    const lookupEvent = eventRef.current;
    const body: Record<string, string> = { [k]: v.trim() };
    if (lookupEvent) body.eventId = lookupEvent;
    try {
      const response = await api<Lookup>("/api/staff/club/lookup", { method: "POST", body: JSON.stringify(body) });
      if (eventRef.current === lookupEvent) setResult(response);
    }
    catch (c) { if (eventRef.current === lookupEvent) setError(msg(c)); } finally { setBusy(false); }
  }
  function submit(e: FormEvent) { e.preventDefault(); if (value.trim()) lookup(kind, value); }
  async function start() {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) { setError("Camera unavailable. Enter the code or phone instead."); return; }
    const my = ++gen.current;
    try {
      setScanning(true);
      const reader = new BrowserQRCodeReader();
      const c = await reader.decodeFromVideoDevice(undefined, video.current!, (res) => {
        if (res && gen.current === my) { const t = res.getText(); stop(); setKind("qrToken"); setValue(t); lookup("qrToken", t); }
      });
      if (gen.current !== my) { c.stop(); return; }
      controls.current = c;
    } catch { if (gen.current === my) stop(); setError("Camera permission denied or unavailable. Enter the code or phone instead."); }
  }
  async function confirm() {
    if (!result || !eventId) return;
    setBusy(true); setError("");
    try {
      const r = await api<{ duplicate: boolean }>("/api/staff/club/check-ins", { method: "POST", body: JSON.stringify({ eventId, memberId: result.member.id, confirm: true }) });
      setDone(r.duplicate ? "Already checked in. No duplicate recorded." : "Checked in."); setResult(undefined); setValue("");
    } catch (c) { setError(msg(c)); } finally { setBusy(false); }
  }
  const canConfirm = result && result.eligible && !result.alreadyCheckedIn && !!eventId && !busy;
  return <div className="workspace-grid">
    <section className="card">
      <div className="card-heading"><div><p className="eyebrow">POPUP ATTENDANCE</p><h2>Check in a member</h2></div></div>
      <div className="form-grid">
        <label>Event<select value={eventId} onChange={(e) => { setEventId(e.target.value); setResult(undefined); setDone(""); setError(""); }}><option value="">Select event</option>{events.map((ev) => <option key={ev.id} value={ev.id}>{ev.title} · {new Date(ev.startAt).toLocaleDateString()}</option>)}</select></label>
        <form className="form-grid" onSubmit={submit}>
          <label>Lookup by<select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}><option value="code">Member code</option><option value="phone">Phone</option><option value="qrToken">QR token</option></select></label>
          <div className="inline-form"><input aria-label="Lookup value" value={value} onChange={(e) => setValue(e.target.value)} placeholder={kind === "code" ? "0001" : kind === "phone" ? "Exact phone number" : "tenvo:member:..."} /><button className="primary" disabled={busy}>Look up</button></div>
        </form>
        <div>{scanning ? <button type="button" onClick={stop}>Stop camera</button> : <button type="button" onClick={start}>Scan member QR</button>}</div>
        <video ref={video} className="scan-video" muted playsInline style={{ display: scanning ? "block" : "none" }} />
        {error && <p className="error" role="alert">{error}</p>}{done && <p className="success">{done}</p>}
      </div>
    </section>
    <section className="card">
      {!result ? <div className="empty"><h3>No member looked up</h3><p>Scanning only looks up. You confirm every check-in.</p></div> : <>
        <p className="eyebrow">CONFIRM CHECK-IN</p><h2>{result.member.name}</h2>
        <div className="stats" style={{ gridTemplateColumns: "repeat(3,1fr)" }}>
          <div><span>Tier</span><strong>{result.membership?.tier ?? "None"}</strong></div>
          <div><span>Status</span><strong>{result.membership?.status ?? "No membership"}</strong></div>
          <div><span>Period ends</span><strong>{result.membership ? new Date(result.membership.currentPeriodEnd).toLocaleDateString() : "—"}</strong></div>
        </div>
        {result.membership?.cancelAtPeriodEnd && <p className="muted">Cancels at period end.</p>}
        <p>{!result.eligible ? <span className="pill bad">Not eligible</span> : <span className="pill ok">Eligible</span>} {result.alreadyCheckedIn && <span className="pill">Already checked in</span>}</p>
        {!eventId && <p className="error">Select an event first.</p>}
        <div className="inline-form"><button onClick={() => setResult(undefined)}>Cancel</button><button className="primary" disabled={!canConfirm} onClick={confirm}>Confirm check-in</button></div>
      </>}
    </section>
  </div>;
}

type Row = { id: string; eventId: string; eventTitle: string; memberName: string; tier: string; membershipStatus: string; checkedInAt: string; staffName: string };
export function AttendanceReport() {
  const [events, setEvents] = useState<Ev[]>([]);
  const [eventId, setEventId] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => { api<{ events: Ev[] }>("/api/staff/club/events").then((d) => { setEvents(d.events); if (d.events[0]) setEventId(d.events[0].id); }).catch(() => {}); }, []);
  useEffect(() => {
    let current = true;
    setRows([]); setTotal(0); setError("");
    if (!eventId) return;
    api<{ attendance: Row[]; total: number }>(`/api/admin/club/attendance?eventId=${encodeURIComponent(eventId)}`)
      .then((d) => { if (current) { setRows(d.attendance); setTotal(d.total); } })
      .catch((c) => { if (current) setError(msg(c)); });
    return () => { current = false; };
  }, [eventId]);
  function csv() {
    const q = (v: string) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const text = [["Event", "Member", "Tier", "Status", "Checked in", "Staff"].join(","), ...rows.map((r) => [r.eventTitle, r.memberName, r.tier, r.membershipStatus, r.checkedInAt, r.staffName].map(q).join(","))].join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = "attendance.csv"; a.click(); URL.revokeObjectURL(a.href);
  }
  return <section className="card"><div className="card-heading"><div><p className="eyebrow">CLUB ATTENDANCE</p><h2>{eventId ? `${total} check-ins` : "Select an event"}</h2></div><button onClick={csv} disabled={!rows.length}>Download CSV</button></div>
    <div className="filters"><label>Event<select value={eventId} onChange={(e) => setEventId(e.target.value)}>{events.map((ev) => <option key={ev.id} value={ev.id}>{ev.title}</option>)}</select></label></div>
    {error && <p className="error">{error}</p>}
    {rows.length === 0 ? <div className="empty"><h3>No check-ins yet</h3><p>Confirmed check-ins appear here.</p></div> : <div className="table-wrap"><table><thead><tr><th>Event</th><th>Member</th><th>Tier</th><th>Status</th><th>Checked in</th><th>Staff</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.eventTitle}</td><td>{r.memberName}</td><td>{r.tier}</td><td>{r.membershipStatus}</td><td>{new Date(r.checkedInAt).toLocaleString()}</td><td>{r.staffName}</td></tr>)}</tbody></table></div>}
  </section>;
}

const templates = [
  ["Mug Club (Paid)", "$15/month", "Mug stays at HB. Extra 4oz at the same price. 10% off everything else. Excludes other discounts, happy hour, merch and events (TBD)."],
  ["Burger Club (Paid)", "$15/month", "One free special monthly. Same 10% off. Excludes other discounts, happy hour, merch and events (TBD)."],
  ["Hammer Head VIP (Paid)", "$300/year", "Both clubs. 15% instead of 10%. Same exclusions (TBD)."],
];
export function ClubTiersPanel({ role }: { role: string }) {
  const [data, setData] = useState<{ plans: any[]; checkoutReady: boolean }>();
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [stripeStatus, setStripeStatus] = useState<{
    mode: "live" | "sandbox";
    credentialConfigured: boolean; webhookConfigured: boolean; expectedPlatformAccountId: string;
    expectedConnectedAccountId: string; platformAccountVerified: boolean; connectedAccountVerified: boolean;
    onboardingComplete: boolean; chargesEnabled: boolean; payoutsEnabled: boolean; linkedToTenant: boolean;
  }>();
  const [verifiedPrices, setVerifiedPrices] = useState<Array<{
    name: string; planId: string | null; productId: string; amountCents: number;
    billingCadence: "monthly" | "annual"; prices: Array<{ id: string; nickname: string | null }>;
    mappedPriceId: string | null;
  }>>([]);
  const [selectedPrices, setSelectedPrices] = useState<Record<string, string>>({});
  const [billingError, setBillingError] = useState("");
  const [billingBusy, setBillingBusy] = useState(false);
  const isOwner = role === "owner";
  const canManageBilling = isOwner || role === "platform_admin";
  const load = () => api<{ plans: any[]; checkoutReady: boolean }>("/api/admin/club/plans").then(setData).catch((c) => setError(msg(c)));
  async function loadStripeStatus() {
    try {
      const status = await api<typeof stripeStatus>("/api/admin/stripe/billing/status");
      if (status) setStripeStatus(status);
    } catch (cause) { setBillingError(msg(cause)); }
  }
  async function loadVerifiedPrices() {
    setBillingBusy(true); setBillingError("");
    try {
      const result = await api<{ plans: typeof verifiedPrices }>("/api/admin/stripe/club-prices");
      setVerifiedPrices(result.plans);
      setSelectedPrices((current) => Object.fromEntries(result.plans
        .filter((plan) => plan.planId && plan.prices.length)
        .map((plan) => {
          const selected = current[plan.planId!];
          const priceId = plan.prices.some((price) => price.id === selected)
            ? selected
            : plan.prices[0]!.id;
          return [plan.planId!, priceId];
        })));
    } catch (cause) { setBillingError(msg(cause)); }
    finally { setBillingBusy(false); }
  }
  useEffect(() => {
    load();
    if (canManageBilling) loadStripeStatus();
  }, []);
  async function install() {
    if (!window.confirm("Install separate paid Hammer club tiers? Existing plans and memberships will be left unchanged.")) return;
    try { await api("/api/admin/club/hammer-tiers", { method: "POST" }); setOk("Paid tier templates installed without changing existing plans or memberships."); await load(); } catch (c) { setError(msg(c)); }
  }
  async function connectTapPass() {
    setBillingBusy(true); setBillingError("");
    try {
      const result = await api<{ url: string | null; onboardingComplete: boolean }>("/api/admin/stripe/connect", { method: "POST", body: JSON.stringify({}) });
      if (result.url) { window.location.assign(result.url); return; }
      await loadStripeStatus();
      setOk("TapPass merchant verified and connected.");
    } catch (cause) { setBillingError(msg(cause)); }
    finally { setBillingBusy(false); }
  }
  async function mapPrice(planId: string) {
    if (!data) {
      setBillingError("Wait for the current mapping status to finish loading before linking a price.");
      return;
    }
    const alreadyMapped = verifiedPrices.some((plan) => plan.planId === planId && !!plan.mappedPriceId)
      || !!data.plans.some((plan) => plan.id === planId && plan.stripeConfigured);
    if (alreadyMapped) {
      setBillingError("This plan already has a stored price mapping. Existing mappings cannot be replaced.");
      return;
    }
    const priceId = selectedPrices[planId];
    if (!priceId) return;
    setBillingBusy(true); setBillingError(""); setOk("");
    try {
      await api("/api/admin/stripe/club-prices/map", { method: "POST", body: JSON.stringify({ planId, priceId }) });
      setOk("Verified existing price linked to the selected paid tier.");
      await Promise.all([load(), loadVerifiedPrices()]);
    } catch (cause) { setBillingError(msg(cause)); }
    finally { setBillingBusy(false); }
  }
  const isPlanMapped = (plan: typeof verifiedPrices[number]) => !!plan.mappedPriceId
    || !!data?.plans.some((item) => item.id === plan.planId && item.stripeConfigured);
  const activePaidPlans = data?.plans.filter(
    (plan) => plan.active && plan.priceCents > 0,
  ) ?? [];
  const allActivePaidPlansMapped = activePaidPlans.length > 0 &&
    activePaidPlans.every((plan) => plan.stripeConfigured);
  const liveBillingReady = Boolean(
    stripeStatus?.mode === "live" &&
      stripeStatus.credentialConfigured &&
      stripeStatus.platformAccountVerified &&
      stripeStatus.connectedAccountVerified &&
      stripeStatus.linkedToTenant &&
      stripeStatus.onboardingComplete &&
      stripeStatus.chargesEnabled &&
      stripeStatus.payoutsEnabled &&
      stripeStatus.webhookConfigured &&
      allActivePaidPlansMapped,
  );
  const readinessSteps: string[] = [];
  if (!stripeStatus) readinessSteps.push("Load the current TapPass billing status.");
  else {
    if (stripeStatus.mode !== "live") readinessSteps.push("Live billing runs only in production.");
    if (!stripeStatus.credentialConfigured) readinessSteps.push("Configure the TapPass live API credential.");
    if (!stripeStatus.platformAccountVerified) readinessSteps.push("Verify the TapPass live platform account.");
    if (!stripeStatus.connectedAccountVerified || !stripeStatus.linkedToTenant) {
      readinessSteps.push("Verify and link the existing Hammer Burger connected account.");
    }
    if (!stripeStatus.onboardingComplete || !stripeStatus.chargesEnabled || !stripeStatus.payoutsEnabled) {
      readinessSteps.push("Confirm the connected merchant is enabled for charges and payouts.");
    }
    if (!stripeStatus.webhookConfigured) readinessSteps.push("Configure the TapPass live webhook signing secret.");
  }
  if (!data) readinessSteps.push("Load Hammer Burger plan and price-mapping status.");
  else if (activePaidPlans.length === 0) {
    readinessSteps.push("Activate at least one approved paid Hammer Burger tier.");
  } else if (!allActivePaidPlansMapped) {
    readinessSteps.push("Verify and map the approved existing price for every active paid plan.");
  }
  return <div className="workspace-grid">
    <section className="card"><p className="eyebrow">CLUB TIERS</p><h2>Plans</h2>{error && <p className="error">{error}</p>}{ok && <p className="success">{ok}</p>}
      {data && <p className="muted">{data.checkoutReady ? "Stripe prices are ready for checkout." : `Checkout is not ready. Verify and link the existing TapPass ${stripeStatus?.mode ?? "selected"} merchant, then map its verified prices.`}</p>}
      <div className="record-list">{(data?.plans ?? []).map((p) => <div className="staff-row" key={p.id}><div><strong>{p.name}</strong><span>${(p.priceCents / 100).toFixed(2)} · {p.billingCadence}</span><small>{p.description}</small>{p.benefits.map((b: any) => <small key={b.key}>{b.label}</small>)}</div><span className={`pill ${p.stripeConfigured ? "ok" : "bad"}`}>{p.stripeConfigured ? "Price ready" : "No Stripe price"}</span></div>)}</div>
      {data && data.plans.length === 0 && <div className="empty"><h3>No tiers yet</h3><p>Install the Hammer templates below.</p></div>}
    </section>
    <section className="card"><p className="eyebrow">HAMMER TEMPLATES</p><h2>Descriptive tiers</h2>
      <div className="record-list">{templates.map(([n, p, d]) => <div className="status-card" key={n}><strong>{n} · {p}</strong><small>{d}</small></div>)}</div>
      <button className="primary mt-4" disabled={role !== "owner"} onClick={install} data-testid="button-install-paid-club-tiers">Install templates</button>{role !== "owner" && <p className="muted">Owner only.</p>}
     </section>
     {canManageBilling && <section className="card owner-billing-panel">
        <p className="eyebrow">{isOwner ? "OWNER BILLING CONTROLS" : "PLATFORM ADMIN BILLING CONTROLS"}</p><h2>TapPass {stripeStatus?.mode === "live" ? "live" : "sandbox"} Connect</h2>
        <p className="muted">For Hammer Burger, Tenvo verifies the TapPass platform and existing merchant before linking its tenant mapping. It does not create Stripe accounts, products, or prices. Live webhook events for other tenants are resolved by each verified connected-account mapping.</p>
        {billingError && <p className="error" role="alert" data-testid="status-stripe-billing-error">{billingError}</p>}
       <div className="billing-account-grid">
           <div className="status-card"><strong>Platform {stripeStatus?.mode ?? "billing"} account</strong><code data-testid="text-platform-test-account-id">{stripeStatus?.expectedPlatformAccountId ?? "Loading…"}</code><small data-testid="status-platform-test-account">{stripeStatus?.platformAccountVerified ? "Verified" : stripeStatus?.credentialConfigured ? "Not verified" : `TapPass ${stripeStatus?.mode ?? "billing"} key not configured`}</small></div>
           <div className="status-card"><strong>Connected {stripeStatus?.mode ?? "billing"} merchant</strong><code data-testid="text-connected-test-account-id">{stripeStatus?.expectedConnectedAccountId ?? "Loading…"}</code><small data-testid="status-connected-test-account">{stripeStatus?.connectedAccountVerified ? "Verified" : stripeStatus?.credentialConfigured ? "Not verified" : "Unavailable until credentials are configured"}</small></div>
       </div>
        {!stripeStatus?.credentialConfigured && <p className="warning">Configure the TapPass {stripeStatus?.mode ?? "billing"} Stripe credential before verifying the existing merchant. No unrelated Replit Stripe account will be substituted.</p>}
       {stripeStatus?.credentialConfigured && stripeStatus.platformAccountVerified && stripeStatus.connectedAccountVerified && <p className={stripeStatus.onboardingComplete && stripeStatus.chargesEnabled && stripeStatus.payoutsEnabled ? "success" : "warning"} role="status">
         {stripeStatus.linkedToTenant ? `Linked to this tenant · ${stripeStatus.onboardingComplete ? "onboarding complete" : "onboarding incomplete"} · ${stripeStatus.chargesEnabled ? "charges enabled" : "charges disabled"} · ${stripeStatus.payoutsEnabled ? "payouts enabled" : "payouts disabled"}` : "Identity verified. Owner confirmation is required to link this existing merchant to the tenant."}
       </p>}
       <div className="billing-actions">
          <button className="primary" onClick={connectTapPass} disabled={billingBusy || !stripeStatus?.credentialConfigured} data-testid="button-connect-tappass-test">
            {billingBusy ? "Verifying…" : stripeStatus?.linkedToTenant ? stripeStatus.onboardingComplete ? "Refresh connection status" : stripeStatus.mode === "live" ? "Check existing live merchant" : "Continue Stripe onboarding" : `Verify and link selected ${stripeStatus?.mode ?? "sandbox"} merchant`}
         </button>
         <button onClick={loadStripeStatus} disabled={billingBusy} data-testid="button-refresh-stripe-status">Refresh status</button>
       </div>
       {stripeStatus?.linkedToTenant && stripeStatus.connectedAccountVerified && <>
         <div className="billing-prices-heading"><div><h3>Verified existing product prices</h3><p className="muted">Only active recurring USD prices with the required amount, cadence, and supplied product ID can be linked.</p></div>
           <button onClick={loadVerifiedPrices} disabled={billingBusy} data-testid="button-load-verified-prices">{billingBusy ? "Checking…" : "Check existing prices"}</button>
         </div>
          {verifiedPrices.map((plan) => <div className="billing-price-row" key={plan.productId} data-testid={`row-verified-product-${plan.productId}`}>
           <div className="billing-price-identity"><strong>{plan.name}</strong><span>${(plan.amountCents / 100).toFixed(2)} · {plan.billingCadence}</span><code>{plan.productId}</code>{plan.mappedPriceId && <small>Currently mapped: {plan.mappedPriceId}</small>}</div>
             {isPlanMapped(plan) ? <div className="mapped-price-lock" data-testid={`status-price-mapped-${plan.planId ?? plan.productId}`}><span className="pill ok">Already mapped</span><small>{plan.mappedPriceId ? <>Current mapping: <code>{plan.mappedPriceId}</code></> : "A price mapping is stored for this plan."}</small><small>Existing price mappings are locked and cannot be replaced here.</small></div> : !plan.planId ? <span className="muted">Install paid templates before mapping.</span> : plan.prices.length === 0 ? <span className="muted">No matching active price found. Nothing was changed.</span> : <div className="billing-price-choice">
              <label>Verified Stripe price<select value={selectedPrices[plan.planId] ?? ""} onChange={(event) => setSelectedPrices({ ...selectedPrices, [plan.planId!]: event.target.value })} data-testid={`select-price-${plan.planId}`}>
               {plan.prices.map((price) => <option key={price.id} value={price.id}>{price.nickname ? `${price.nickname} · ` : ""}{price.id}</option>)}
             </select></label>
               <button className="primary" onClick={() => mapPrice(plan.planId!)} disabled={billingBusy || !data || !selectedPrices[plan.planId] || isPlanMapped(plan)} data-testid={`button-map-price-${plan.planId}`}>Link existing price</button>
           </div>}
         </div>)}
       </>}
       {!stripeStatus?.webhookConfigured && <p className="muted">Signed webhook processing is not configured. A successful Checkout redirect alone never activates a paid membership.</p>}
        {ok && <p className="success" role="status" data-testid="status-billing-success">{ok}</p>}
      </section>}
      {canManageBilling && <section className="card readiness-card" aria-labelledby="stripe-readiness-title">
        <div className="readiness-heading"><div><p className="eyebrow">LIVE STRIPE READINESS</p><h2 id="stripe-readiness-title">Live billing is <span className={liveBillingReady ? "pill ok" : "readiness-not-ready"}>{liveBillingReady ? "READY" : "NOT READY"}</span></h2></div>
         <button onClick={() => { loadStripeStatus(); load(); }} disabled={billingBusy} data-testid="button-refresh-stripe-readiness">Refresh readiness</button></div>
         <p className="readiness-statement" data-testid="status-live-billing-readiness">
           {liveBillingReady
             ? "TapPass live account, connected merchant, signing secret, and active paid-plan mappings are verified. Checkout uses direct merchant billing with no TapPass fee."
             : "Live readiness is calculated from the verified TapPass account, Hammer Burger tenant mapping, enabled merchant status, webhook secret, and stored plan prices. Checkout redirects alone never activate membership."}
         </p>
         <p className="muted">Operator-confirmed endpoint: https://tenvo.app/api/webhooks/stripe · invoice.paid, invoice.payment_failed, customer.subscription.updated, customer.subscription.deleted. Delivery and signature matching remain unverified until a signed live event is received.</p>
         {!stripeStatus && <div className="readiness-skeleton" data-testid="loading-stripe-readiness"><i/><i/><i/></div>}
         {stripeStatus && <>
          <div className="readiness-grid">
             <div className="status-card"><strong>TapPass platform</strong><span className={`pill ${stripeStatus.platformAccountVerified ? "ok" : "bad"}`} data-testid="status-platform-approval">{stripeStatus.platformAccountVerified ? "Verified" : "Not verified"}</span><small>{stripeStatus.expectedPlatformAccountId}</small></div>
             <div className="status-card"><strong>Hammer Burger merchant</strong><span className={`pill ${stripeStatus.linkedToTenant && stripeStatus.connectedAccountVerified ? "ok" : "bad"}`}>{stripeStatus.linkedToTenant && stripeStatus.connectedAccountVerified ? "Verified and linked" : "Not linked"}</span><small>{stripeStatus.expectedConnectedAccountId} · {stripeStatus.chargesEnabled ? "charges enabled" : "charges disabled"} · {stripeStatus.payoutsEnabled ? "payouts enabled" : "payouts disabled"}</small></div>
             <div className="status-card"><strong>Integration mode</strong><span data-testid="text-stripe-integration-mode">{stripeStatus.mode === "live" ? "Live" : "Sandbox"}</span><small>{stripeStatus.mode === "live" ? "Live is selected only in production." : "Test credentials cannot process live events."}</small></div>
             <div className="status-card"><strong>Webhook signing secret</strong><span className={`pill ${stripeStatus.webhookConfigured ? "ok" : "bad"}`} data-testid="status-test-stripe-configuration">{stripeStatus.webhookConfigured ? "Configured" : "Not configured"}</span><small>Endpoint delivery is verified separately.</small></div>
          </div>
          <div className="readiness-plans">
            <div className="section-heading"><div><h3>Hammer Burger plans</h3><small className="muted">Current Tenvo plans and stored Stripe mappings.</small></div><span>{data?.plans.filter((plan) => plan.active).length ?? 0} active</span></div>
            {!data || data.plans.length === 0 ? <p className="muted">No plan records are available.</p> : <div className="readiness-plan-list">{data.plans.map((plan) => <div className="readiness-plan" key={plan.id} data-testid={`row-readiness-plan-${plan.id}`}>
              <div><strong>{plan.name}</strong><small>{plan.active ? "Active" : "Inactive"} · ${(plan.priceCents / 100).toFixed(2)} / {plan.billingCadence}</small></div>
              <span className={`pill ${plan.stripeConfigured ? "ok" : "bad"}`} data-testid={`status-readiness-mapping-${plan.id}`}>{plan.stripeConfigured ? "Price mapping stored" : "No price mapping"}</span>
            </div>)}</div>}
          </div>
          {readinessSteps.length > 0 && <div className="readiness-steps"><h3>Remaining readiness steps</h3><ul>{readinessSteps.map((step, index) => <li key={`${index}-${step}`} data-testid={`text-readiness-step-${index}`}>{step}</li>)}</ul></div>}
        </>}
      </section>}
   </div>;
}
