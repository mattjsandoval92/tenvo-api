import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { FlaskConical, KeyRound, RefreshCw, ShieldOff, ShoppingBag, Gift, Smartphone } from "lucide-react";
import { api } from "./api";
import type { RewardsTestDevice, RewardsTestIntent, RewardsTestOperation, RewardsTestSnapshot } from "../../src/shared/rewards-test";
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState, Input, Label, NativeSelect, Sheet, Skeleton, type BadgeTone } from "./components/ui";
import "./RewardsTestPanel.css";
import { RewardsMigrationControl } from "./RewardsMigrationControl";

const BASE = "/api/admin/rewards-test";
const INTENT_KEY = "tenvo-rewards-test-pending-intent";
type OpResult = { operation: RewardsTestOperation };
type Pairing = { id: string; code: string; expiresAt: string; deviceExpiresInMinutes: number };
type LiveState = "idle" | "connecting" | "connected" | "refreshing" | "polling";

const STATE: Record<RewardsTestOperation["state"], { label: string; tone: BadgeTone; note: string }> = {
  confirmed: { label: "Square confirmed", tone: "sage", note: "Square Sandbox confirmed this synthetic operation." },
  pending: { label: "Pending — not confirmed", tone: "ochre", note: "Square has not confirmed yet. Do not treat as complete." },
  failed: { label: "Failed", tone: "terracotta", note: "Square did not complete this synthetic operation." },
  needs_review: { label: "Needs review — outcome uncertain", tone: "plum", note: "Outcome is uncertain. Stop testing in this workspace and ask a platform administrator to reconcile this exact order before creating another operation." },
};

const money = (c: number) => `$${(c / 100).toFixed(2)}`;
const when = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); };
const num = (v: number | null | undefined) => (v === null || v === undefined ? "Unavailable" : v.toLocaleString());
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c => (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16)));

function readIntent(): RewardsTestIntent | null {
  try { const raw = sessionStorage.getItem(INTENT_KEY); return raw ? (JSON.parse(raw) as RewardsTestIntent) : null; } catch { return null; }
}
function errOperation(e: unknown): RewardsTestOperation | null {
  const op = (e as { payload?: { operation?: RewardsTestOperation } })?.payload?.operation;
  return op && typeof op.id === "string" ? op : null;
}
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Request failed");

function SyntheticTag() {
  return <span className="rt-tags" data-testid="text-synthetic-tags"><Badge tone="navy">SYNTHETIC</Badge><Badge tone="outline">SQUARE SANDBOX</Badge><Badge tone="ochre">BETA TEST</Badge></span>;
}

export function RewardsTestPanel() {
  const [snap, setSnap] = useState<RewardsTestSnapshot | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "info" | "warning" | "error"; title: string; body: string } | null>(null);
  const [stored, setStored] = useState<RewardsTestIntent | null>(() => readIntent());
  const [retiredWorkspaceIds, setRetiredWorkspaceIds] = useState<string[]>([]);
  const [kind, setKind] = useState<"purchase" | "redeem">("purchase");
  const [amount, setAmount] = useState("12.40");
  const [tierId, setTierId] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pairName, setPairName] = useState("");
  const [pairMinutes, setPairMinutes] = useState("60");
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<RewardsTestDevice | null>(null);
  const [liveState, setLiveState] = useState<LiveState>("idle");
  const alive = useRef(true);
  const loadGeneration = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = useCallback(async (quiet = false) => {
    const generation = ++loadGeneration.current;
    if (!quiet) setLoading(true);
    try {
      const s = await api<RewardsTestSnapshot>(BASE);
      if (alive.current && generation === loadGeneration.current) { setSnap(s); setLoadError(""); }
      return true;
    }
    catch (e) {
      if (alive.current && generation === loadGeneration.current && !quiet) setLoadError(errMsg(e));
      return false;
    }
    finally { if (alive.current && generation === loadGeneration.current) setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!snap?.ready || !snap.workspace?.id) { setLiveState("idle"); return; }
    if (typeof EventSource === "undefined") { setLiveState("polling"); return; }
    let cancelled = false;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    setLiveState("connecting");
    const source = new EventSource(`${BASE}/events?after=${encodeURIComponent(snap.eventCursor || "0")}`);
    source.onopen = () => setLiveState("connected");
    source.onerror = () => setLiveState("polling");
    const handleChange = () => {
      setLiveState("refreshing");
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void load(true).then(ok => { if (!cancelled && alive.current) setLiveState(ok ? "connected" : "polling"); });
      }, 250);
    };
    source.addEventListener("rewards-test.loyalty.changed", handleChange);
    return () => {
      cancelled = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      source.removeEventListener("rewards-test.loyalty.changed", handleChange);
      source.close();
    };
  }, [load, snap?.eventCursor, snap?.ready, snap?.workspace?.id]);

  useEffect(() => {
    if (!snap?.ready) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [load, snap?.ready]);

  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") void load(true); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const hasPending = !!snap?.operations.some(o => o.state === "pending");
  const hasUnresolved = !!snap?.operations.some(o => o.state === "pending" || o.state === "needs_review");
  useEffect(() => {
    if (!hasPending) return;
    const t = window.setInterval(() => { void load(true); }, 5000);
    return () => window.clearInterval(t);
  }, [hasPending, load]);

  const describe = (op: RewardsTestOperation) => {
    const s = STATE[op.state];
    setNotice({ tone: op.state === "confirmed" ? "info" : op.state === "pending" ? "warning" : "error", title: `${op.kind === "purchase" ? "Synthetic purchase" : "Synthetic redemption"}: ${s.label}`, body: s.note });
  };

  const send = async (intent: RewardsTestIntent) => {
    setBusy("op");
    try {
      const res = await api<OpResult>(`${BASE}/operations`, { method: "POST", body: JSON.stringify(intent) });
      sessionStorage.removeItem(INTENT_KEY); setStored(null);
      describe(res.operation);
    } catch (e) {
      const op = errOperation(e);
      if (op) { sessionStorage.removeItem(INTENT_KEY); setStored(null); describe(op); }
      else setNotice({ tone: "error", title: "Outcome unknown — request saved", body: `${errMsg(e)}. The exact same request (same key) is saved in this tab and can be resent safely. Do not start a new one.` });
    } finally { setBusy(null); void load(true); }
  };

  const amountCents = Math.round(Number(amount) * 100);
  const amountValid = Number.isFinite(amountCents) && amountCents >= 100 && amountCents <= 10000;
  const tier = snap?.tiers.find(t => t.id === tierId) ?? null;
  const canSubmit = !!snap?.ready && !stored && !hasUnresolved && amountValid && (kind === "purchase" || !!tier);

  const confirmOperation = () => {
    if (!canSubmit) return;
    const intent: RewardsTestIntent = { workspaceId: snap!.workspace!.id, requestId: uuid(), kind, amountCents, confirmed: true, ...(kind === "redeem" && tier ? { rewardTierId: tier.id } : {}) };
    sessionStorage.setItem(INTENT_KEY, JSON.stringify(intent)); // persist BEFORE first POST
    setStored(intent); setConfirmOpen(false);
    void send(intent);
  };

  const retryOp = async (id: string) => {
    setBusy(`retry-${id}`);
    try { describe((await api<OpResult>(`${BASE}/operations/${id}/retry`, { method: "POST", body: "{}" })).operation); }
    catch (e) { const op = errOperation(e); if (op) describe(op); else setNotice({ tone: "error", title: "Status refresh failed", body: errMsg(e) }); }
    finally { setBusy(null); void load(true); }
  };

  const provision = async () => {
    setBusy("provision");
    try { setSnap(await api<RewardsTestSnapshot>(`${BASE}/provision`, { method: "POST", body: "{}" })); setNotice(null); }
    catch (e) { setNotice({ tone: "error", title: "Could not prepare the synthetic workspace", body: errMsg(e) }); }
    finally { setBusy(null); }
  };

  const pair = async (e: FormEvent) => {
    e.preventDefault();
    const mins = Number(pairMinutes);
    if (!pairName.trim() || !(mins >= 15 && mins <= 1440)) return;
    setBusy("pair");
    try { setPairing(await api<Pairing>(`${BASE}/pairings`, { method: "POST", body: JSON.stringify({ name: pairName.trim(), lifetimeMinutes: mins }) })); setPairName(""); void load(true); }
    catch (er) { setNotice({ tone: "error", title: "Pairing code not created", body: errMsg(er) }); }
    finally { setBusy(null); }
  };

  const revoke = async () => {
    if (!revokeTarget) return;
    const id = revokeTarget.id;
    setBusy(`revoke-${id}`);
    try { await api(`${BASE}/devices/${id}/revoke`, { method: "POST", body: "{}" }); setRevokeTarget(null); void load(true); }
    catch (e) { setNotice({ tone: "error", title: "Device not revoked", body: errMsg(e) }); }
    finally { setBusy(null); }
  };

  if (loading && !snap) return (
    <Card aria-busy="true" data-testid="rewards-test-loading"><CardContent><Skeleton style={{ height: 24, width: "40%" }} /><Skeleton style={{ height: 96, marginTop: 16 }} /><Skeleton style={{ height: 160, marginTop: 16 }} /></CardContent></Card>
  );
  if (loadError && !snap) return (
    <Card><CardContent><Alert tone="error" title="Rewards tester unavailable">{loadError}</Alert><Button className="rt-mt" onClick={() => void load()} data-testid="button-retry-load"><RefreshCw size={16} />Retry</Button></CardContent></Card>
  );
  if (!snap) return null;

  const ws = snap.workspace;
  const now = Date.now();
  const devState = (d: RewardsTestDevice) => d.revokedAt ? { label: "Revoked", tone: "terracotta" as BadgeTone } : new Date(d.expiresAt).getTime() <= now ? { label: "Expired", tone: "outline" as BadgeTone } : { label: "Active (test only)", tone: "sage" as BadgeTone };

  return (
    <div className="rt" data-testid="rewards-test-panel">
      <RewardsMigrationControl workspaceId={snap.workspace?.id} onHistory={setRetiredWorkspaceIds} onChanged={() => { setPairing(null); void load(true); }} />
      <div className="rt-banner" role="note">
        <FlaskConical size={20} aria-hidden="true" />
        <div><SyntheticTag /><p>Isolated beta tester. Nothing here touches a real restaurant, guest, or live service. Live rewards are <b>not enabled</b>. Only a <b>Square confirmed</b> state means Square accepted the synthetic operation.</p></div>
      </div>

      <Card>
        <CardHeader><div><CardTitle>Synthetic workspace</CardTitle><CardDescription>Independent of any selected client workspace.</CardDescription></div>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} data-testid="button-refresh"><RefreshCw size={16} />{loading ? "Refreshing" : "Refresh status"}</Button></CardHeader>
        <CardContent>
          {ws ? (
            <dl className="rt-kv" data-testid="text-workspace">
              <div><dt>Label</dt><dd>{ws.label}</dd></div>
              <div><dt>Environment</dt><dd><Badge tone="outline">SQUARE {ws.environment.toUpperCase()}</Badge></dd></div>
              <div><dt>Workspace ID</dt><dd className="mono">{ws.id}</dd></div>
              <div><dt>Status</dt><dd>{snap.ready ? <Badge tone="sage">Ready for tests</Badge> : <Badge tone="ochre">Not ready</Badge>}</dd></div>
            </dl>
          ) : <p className="muted">No synthetic workspace prepared yet.</p>}
          {snap.message && <Alert tone="info" className="rt-mt">{snap.message}</Alert>}
          {!snap.enabled && <Alert tone="warning" title="Tester disabled" className="rt-mt">The rewards tester is turned off on this server.</Alert>}
          {snap.enabled && (!snap.configured || !snap.storageReady || snap.setupNeeded.length > 0) && (
            <Alert tone="warning" title="Setup needed" className="rt-mt">
              {snap.setupNeeded.length ? <ul className="rt-list">{snap.setupNeeded.map(s => <li key={s}>{s}</li>)}</ul> : "Server configuration or storage is not ready."}
            </Alert>
          )}
          {snap.enabled && snap.configured && snap.storageReady && !snap.ready && (
            <Button className="rt-mt" onClick={provision} disabled={busy === "provision"} data-testid="button-provision">{busy === "provision" ? "Preparing" : "Prepare isolated workspace"}</Button>
          )}
        </CardContent>
      </Card>

      {snap.ready && <p className="rt-live" role="status" data-testid="rewards-test-live-status">
        {liveState === "connected" ? "Sandbox event stream connected. Balance and activity refresh from Square." :
          liveState === "refreshing" ? "Sandbox update received. Refreshing confirmed Square state…" :
            "Using automatic and foreground refresh while the event stream connects."}
      </p>}
      {notice && <Alert tone={notice.tone} title={notice.title} data-testid="status-operation">{notice.body}</Alert>}

      {stored && (
        <Alert tone="warning" title="Unsent or unconfirmed request in this tab" data-testid="status-stored-intent">
          {stored.kind === "purchase" ? "Synthetic purchase" : "Synthetic redemption"} of <span className="mono">{money(stored.amountCents)}</span>, key <span className="mono">{stored.requestId.slice(0, 8)}</span>. Resending uses the same key so Square cannot double-charge.
          <div className="rt-actions">
            {(stored.workspaceId ? retiredWorkspaceIds.includes(stored.workspaceId) : retiredWorkspaceIds.length > 0) ?
              <><p>This request belongs to a retired workspace. Its server history is preserved; it cannot be resent to another merchant.</p>
              <Button size="sm" onClick={() => { sessionStorage.removeItem(INTENT_KEY); setStored(null); }}>Clear retired request from this tab</Button></> :
              <Button size="sm" onClick={() => void send(stored)} disabled={busy === "op"} data-testid="button-resend-intent">{busy === "op" ? "Sending" : "Resend same request"}</Button>}
          </div>
        </Alert>
      )}

      <div className="rt-grid">
        <Card>
          <CardHeader><div><CardTitle>Synthetic balance</CardTitle><CardDescription>{snap.points?.customerLabel ?? "Test customer unavailable"}</CardDescription></div></CardHeader>
          <CardContent>
            <div className="rt-metrics">
              <div><small>Available</small><strong className="mono" data-testid="text-points-available">{num(snap.points?.available)}</strong></div>
              <div><small>Lifetime</small><strong className="mono" data-testid="text-points-lifetime">{num(snap.points?.lifetime)}</strong></div>
            </div>
            <h3 className="rt-h3">Reward tiers</h3>
            {snap.tiers.length ? <ul className="rt-rows">{snap.tiers.map(t => <li key={t.id}><span>{t.name}</span><span className="mono">{t.points.toLocaleString()} pts</span></li>)}</ul> : <p className="muted">Tiers unavailable.</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><div><CardTitle>Run a test</CardTitle><CardDescription>Synthetic only. $1.00 to $100.00. The server controls the Square test payment source.</CardDescription></div></CardHeader>
          <CardContent>
            <form className="rt-form" onSubmit={e => { e.preventDefault(); if (canSubmit) setConfirmOpen(true); }}>
              <fieldset className="rt-seg"><legend className="ui-label">Operation</legend>
                <label><input type="radio" name="rt-kind" checked={kind === "purchase"} onChange={() => setKind("purchase")} data-testid="radio-purchase" /><ShoppingBag size={16} aria-hidden="true" />Purchase</label>
                <label><input type="radio" name="rt-kind" checked={kind === "redeem"} onChange={() => setKind("redeem")} data-testid="radio-redeem" /><Gift size={16} aria-hidden="true" />Redeem</label>
              </fieldset>
              <div><Label htmlFor="rt-amount">Synthetic amount (USD)</Label>
                <Input id="rt-amount" inputMode="decimal" type="number" min={1} max={100} step={0.01} value={amount} onChange={e => setAmount(e.target.value)} aria-invalid={!amountValid} data-testid="input-amount" />
                {!amountValid && <small className="rt-err">Enter $1.00 to $100.00.</small>}</div>
              {kind === "redeem" && <div><Label htmlFor="rt-tier">Reward tier</Label>
                <NativeSelect id="rt-tier" value={tierId} onChange={e => setTierId(e.target.value)} disabled={!snap.tiers.length} data-testid="select-tier">
                  <option value="">{snap.tiers.length ? "Choose a tier" : "Tiers unavailable"}</option>
                  {snap.tiers.map(t => <option key={t.id} value={t.id}>{t.name} — {t.points} pts</option>)}
                </NativeSelect></div>}
              <Button type="submit" disabled={!canSubmit || busy === "op"} data-testid="button-review-operation">Review and confirm</Button>
              {!snap.ready && <small className="muted">Available once the synthetic workspace is ready.</small>}
              {stored && <small className="muted">Resolve the saved request above first.</small>}
              {hasUnresolved && <small className="muted">The synthetic workspace has an operation that Square has not conclusively resolved. Start no new purchase or redemption until that exact operation is confirmed or reconciled.</small>}
            </form>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><div><CardTitle>Synthetic operations</CardTitle><CardDescription>Order IDs are shared with the paired test app.{hasPending ? " Checking pending items every 5 seconds." : ""}</CardDescription></div></CardHeader>
        <CardContent>
          {snap.operations.length === 0 ? <EmptyState icon={<FlaskConical size={28} />} title="No synthetic operations yet">Run a test purchase to see Square Sandbox results here.</EmptyState> : (
            <ul className="rt-ops">{snap.operations.map(op => { const s = STATE[op.state]; return (
              <li key={op.id} data-testid={`row-operation-${op.id}`}>
                <div className="rt-op-main"><SyntheticTag /><strong>{op.kind === "purchase" ? "Purchase" : "Redemption"} <span className="mono">{money(op.amountCents)}</span></strong><Badge tone={s.tone} data-testid={`status-operation-${op.id}`}>{s.label}</Badge></div>
                <p className="muted rt-small">{s.note}</p>
                <dl className="rt-kv rt-small">
                  <div><dt>Order</dt><dd className="mono">{op.orderId ?? "Not assigned"}</dd></div>
                  <div><dt>Payment</dt><dd className="mono">{op.paymentId ?? "None"}</dd></div>
                  {op.kind === "redeem" && <div><dt>Reward</dt><dd className="mono">{op.rewardId ?? "None"}</dd></div>}
                  {op.errorCode && <div><dt>Error</dt><dd className="mono">{op.errorCode}</dd></div>}
                  <div><dt>Updated</dt><dd className="mono">{when(op.updatedAt)}</dd></div>
                </dl>
                {op.state === "pending" && <Button size="sm" variant="outline" onClick={() => void retryOp(op.id)} disabled={busy === `retry-${op.id}`} data-testid={`button-retry-${op.id}`}><RefreshCw size={14} />{busy === `retry-${op.id}` ? "Checking" : "Retry this operation"}</Button>}
              </li>); })}</ul>
          )}
          <h3 className="rt-h3">Activity</h3>
          {snap.activity.length ? <ul className="rt-rows">{snap.activity.map(a => <li key={a.id}><span>{a.type} <small className="muted mono">{when(a.createdAt)}</small></span><span className="mono">{a.points === null ? "Unavailable" : `${a.points > 0 ? "+" : ""}${a.points} pts`}</span></li>)}</ul> : <p className="muted">No activity reported by Square.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><div><CardTitle>Paired test devices</CardTitle><CardDescription>Pairing codes contain six digits, work once, and expire after 10 minutes. Enter the code with or without its space.</CardDescription></div></CardHeader>
        <CardContent>
          <form className="rt-pair" onSubmit={pair}>
            <div><Label htmlFor="rt-pname">Device name</Label><Input id="rt-pname" value={pairName} onChange={e => setPairName(e.target.value)} maxLength={60} required data-testid="input-device-name" /></div>
            <div><Label htmlFor="rt-pmin">Device lifetime (minutes)</Label><Input id="rt-pmin" type="number" min={15} max={1440} value={pairMinutes} onChange={e => setPairMinutes(e.target.value)} data-testid="input-device-minutes" /></div>
            <Button type="submit" disabled={busy === "pair" || !snap.ready} data-testid="button-create-pairing"><KeyRound size={16} />{busy === "pair" ? "Creating" : "Create pairing code"}</Button>
          </form>
          {pairing && <div className="rt-code" role="status" data-testid="text-pairing-code">
            <small>Shown once. Enter with or without the space. Expires {when(pairing.expiresAt)}. Paired device access lasts {pairing.deviceExpiresInMinutes} minutes.</small>
            <strong className="mono">{pairing.code}</strong>
            <Button size="sm" variant="ghost" onClick={() => setPairing(null)} data-testid="button-dismiss-code">Hide code</Button>
          </div>}
          {snap.devices === undefined ? <p className="muted rt-mt">Device list unavailable.</p> : snap.devices.length === 0 ? <p className="muted rt-mt">No paired test devices.</p> : (
            <ul className="rt-rows rt-mt">{snap.devices.map(d => { const st = devState(d); return (
              <li key={d.id} data-testid={`row-device-${d.id}`}><span><Smartphone size={16} aria-hidden="true" /> {d.name} <Badge tone={st.tone}>{st.label}</Badge><small className="muted mono"> {d.revokedAt ? `revoked ${when(d.revokedAt)}` : `expires ${when(d.expiresAt)}`}</small></span>
                {st.label.startsWith("Active") && <Button size="sm" variant="outline" onClick={() => setRevokeTarget(d)} data-testid={`button-revoke-${d.id}`}><ShieldOff size={14} />Revoke</Button>}</li>); })}</ul>
          )}
        </CardContent>
      </Card>

      <Sheet open={confirmOpen} onOpenChange={setConfirmOpen} title={kind === "purchase" ? "Confirm synthetic purchase" : "Confirm synthetic redemption"}
        description="Square Sandbox only. No real money, guest, or restaurant is involved."
        footer={<><Button variant="outline" onClick={() => setConfirmOpen(false)} data-testid="button-cancel-confirm">Cancel</Button><Button onClick={confirmOperation} disabled={!canSubmit} data-testid="button-confirm-operation">Confirm sandbox {kind === "purchase" ? "purchase" : "redemption"}</Button></>}>
        <SyntheticTag />
        <dl className="rt-kv rt-mt"><div><dt>Amount</dt><dd className="mono">{amountValid ? money(amountCents) : "Invalid"}</dd></div>{kind === "redeem" && <div><dt>Tier</dt><dd>{tier ? `${tier.name} (${tier.points} pts)` : "None"}</dd></div>}</dl>
        <p className="rt-mt">{kind === "purchase" ? "Creates a Square Sandbox test order paid with the server's test payment source. Points are only earned once Square confirms." : `Reserves ${tier ? tier.points : "the tier's"} synthetic points while Square processes the redemption. Reserved points are released if it fails.`}</p>
        <p className="muted">Result may come back pending. Only "Square confirmed" means complete. Live rewards remain disabled.</p>
      </Sheet>

      <Sheet open={!!revokeTarget} onOpenChange={o => { if (!o) setRevokeTarget(null); }} title="Revoke test device?" description={revokeTarget ? `${revokeTarget.name} will lose access to the synthetic workspace immediately.` : undefined}
        footer={<><Button variant="outline" onClick={() => setRevokeTarget(null)} data-testid="button-cancel-revoke">Cancel</Button><Button onClick={revoke} disabled={!!busy?.startsWith("revoke")} data-testid="button-confirm-revoke">Revoke device</Button></>}>
        <p>This cannot be undone. Create a new pairing code to reconnect.</p>
      </Sheet>
    </div>
  );
}
