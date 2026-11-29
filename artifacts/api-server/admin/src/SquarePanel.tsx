import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { SquareLoyaltyView } from "./SquareLoyaltyView";
import { SquarePilotPanel } from "./SquarePilotPanel";
import "./SquarePanel.css";

type Env = "sandbox" | "production";
export type SquareState = {
  environment: Env;
  configured: boolean;
  setupNeeded: string[];
  storageReady: boolean;
  status: string;
  merchant: { id: string; name: string } | null;
  locations: { id: string; name: string; status: string }[];
  selectedLocationIds: string[];
  permissions: string[];
  missingPermissions: string[];
  expiresAt: string | null;
  lastCheckedAt: string | null;
  error: string | null;
  loyalty: {
    status: string;
    programId: string | null;
    locationIds: string[];
    accrualRules: Array<Record<string, unknown>>;
    rewardTiers: Array<Record<string, unknown>>;
    terminology: unknown;
    expirationPolicy: unknown;
  };
  webhook: {
    configured: boolean;
    missing: string[];
    notificationUrl: string | null;
    status: string;
    lastReceivedAt: string | null;
    lastEventType: string | null;
  };
  rewardsActive: false;
  generation: number;
};

const RETURN_MESSAGES: Record<string, { tone: "ok" | "warn" | "bad"; text: string }> = {
  connected: { tone: "ok", text: "Square returned from authorization. The status below is reloaded from the server and is the source of truth." },
  denied: { tone: "warn", text: "Authorization was declined in Square. Nothing was changed." },
  failed: { tone: "bad", text: "Square authorization did not complete. Review the status below and try again." },
  invalid_state: { tone: "bad", text: "The authorization response could not be verified (expired or mismatched request). Start the connection again." },
};

function fmt(value: string | null) {
  if (!value) return "Not available";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}
function readQuery() {
  const q = new URLSearchParams(window.location.search);
  const env = q.get("square_env");
  return { outcome: q.get("square"), env: env === "sandbox" || env === "production" ? (env as Env) : null };
}

export function SquarePanel() {
  const initial = readQuery();
  const [env, setEnv] = useState<Env>(initial.env ?? "production");
  const [returnMsg, setReturnMsg] = useState<{ env: Env; outcome: string } | null>(
    initial.outcome && RETURN_MESSAGES[initial.outcome] ? { env: initial.env ?? "production", outcome: initial.outcome } : null,
  );
  const [state, setState] = useState<SquareState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<"" | "connect" | "refresh" | "save" | "disconnect">("");
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const reqId = useRef(0);
  const envRef = useRef(env);
  envRef.current = env;

  const base = `/api/admin/integrations/square/${env}`;
  const shareLink = `${window.location.origin}${window.location.pathname}?panel=square`;

  const apply = useCallback((s: SquareState) => {
    setState(s);
    setSelected(s.selectedLocationIds.filter((id) => s.locations.some((l) => l.id === id && l.status === "ACTIVE")));
  }, []);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    const forEnv = envRef.current;
    setLoading(true);
    setLoadError("");
    try {
      const s = await api<SquareState>(`/api/admin/integrations/square/${forEnv}`);
      if (id !== reqId.current || forEnv !== envRef.current) return;
      apply(s);
    } catch (e) {
      if (id !== reqId.current) return;
      setState(null);
      setLoadError(e instanceof Error ? e.message : "Unable to load Square status");
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [apply]);

  useEffect(() => {
    setState(null);
    setActionError("");
    setNotice("");
    setConfirmOpen(false);
    void load();
    return () => { reqId.current += 1; };
  }, [env, load]);

  // Strip callback params from the URL once read, keep stable deep link.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.has("square") || q.has("square_env")) {
      q.delete("square");
      q.delete("square_env");
      q.set("panel", "square");
      window.history.replaceState(window.history.state, "", `${window.location.pathname}?${q.toString()}`);
    }
  }, []);

  async function mutate(kind: "refresh" | "save" | "disconnect", path: string, method: string, body: object) {
    const id = ++reqId.current;
    const forEnv = env;
    setBusy(kind);
    setActionError("");
    setNotice("");
    try {
      const s = await api<SquareState>(`${base}/${path}`, { method, body: JSON.stringify(body) });
      if (id !== reqId.current || forEnv !== envRef.current) return;
      apply(s);
      setNotice(kind === "save" ? "Location selection saved." : kind === "disconnect" ? "Square access removed for this workspace." : "Status refreshed from Square.");
      setConfirmOpen(false);
    } catch (e) {
      if (id !== reqId.current) return;
      setActionError(e instanceof Error ? e.message : "Request failed");
      if ((e as { payload?: { reason?: string } }).payload?.reason === "conflict") { setBusy(""); void load(); }
    } finally {
      if (id === reqId.current) setBusy("");
    }
  }

  async function connect() {
    const id = ++reqId.current;
    const forEnv = env;
    setBusy("connect");
    setActionError("");
    try {
      const { authorizationUrl } = await api<{ authorizationUrl: string }>(`${base}/connect`, { method: "POST", body: JSON.stringify({}) });
      if (id !== reqId.current || forEnv !== envRef.current) return;
      if (!authorizationUrl) throw new Error("Square did not return an authorization link.");
      window.location.assign(authorizationUrl);
    } catch (e) {
      if (id !== reqId.current) return;
      setActionError(e instanceof Error ? e.message : "Unable to start Square authorization");
      setBusy("");
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(shareLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  const connected = !!state?.merchant;
  const blocked = !state || !state.configured || !state.storageReady;
  const activeLocations = state?.locations.filter((l) => l.status === "ACTIVE") ?? [];
  const dirty = state ? [...selected].sort().join() !== [...state.selectedLocationIds].sort().join() : false;
  const anyBusy = busy !== "" || loading;
  const ret = returnMsg && RETURN_MESSAGES[returnMsg.outcome];

  return (
    <section className="card sq-panel" data-testid="panel-square">
      <div className="card-heading sq-heading">
        <div>
          <p className="eyebrow">SQUARE · SELLER CONNECTION</p>
          <h2>Square account</h2>
          <p className="muted">Connect the restaurant's own Square seller account. Tenvo never sees or stores Square passwords in this browser.</p>
        </div>
        <div className="sq-env" role="radiogroup" aria-label="Square environment">
          {(["production", "sandbox"] as Env[]).map((e) => (
            <button key={e} type="button" role="radio" aria-checked={env === e} className={env === e ? "selected" : ""} disabled={busy !== ""} onClick={() => setEnv(e)} data-testid={`button-env-${e}`}>
              {e === "production" ? "Production (live)" : "Sandbox (test)"}
            </button>
          ))}
        </div>
      </div>

      <div className={`sq-env-banner sq-${env}`} data-testid="text-environment">
        {env === "production" ? "Production: real seller account, real locations." : "Sandbox: Square test environment. Nothing here affects live sales."}
      </div>

      {ret && returnMsg && (
        <div className={`sq-callout sq-${ret.tone}`} role="status" data-testid="status-square-return">
          <span><b>{returnMsg.env === "production" ? "Production" : "Sandbox"}:</b> {ret.text}</span>
          <button type="button" onClick={() => setReturnMsg(null)} aria-label="Dismiss message">Dismiss</button>
        </div>
      )}

      <div className="sq-callout sq-info">
        Connecting Square does not activate member rewards and does not start any subscription or charge. Loyalty program settings stay in Square; paid memberships are managed separately.
      </div>

      {loading && !state ? (
        <div className="sq-skeleton" aria-busy="true" aria-label="Loading Square status"><i /><i /><i /></div>
      ) : loadError ? (
        <div className="sq-callout sq-bad" role="alert">
          <span>{loadError}</span>
          <button type="button" onClick={() => void load()} data-testid="button-retry">Retry</button>
        </div>
      ) : state ? (
        <>
          {(!state.configured || state.setupNeeded.length > 0 || !state.storageReady) && (
            <div className="sq-callout sq-warn" data-testid="list-setup-needed">
              <div>
                <b>Setup needed before connecting</b>
                {state.setupNeeded.length > 0 && <ul>{state.setupNeeded.map((n) => <li key={n}><code>{n}</code></li>)}</ul>}
                {!state.storageReady && <p>Secure token storage is not ready.</p>}
              </div>
            </div>
          )}

          <div className="sq-status-grid">
            <div><span>Status</span><strong data-testid="text-status">{state.status.replaceAll("_", " ")}</strong></div>
            <div><span>Seller</span><strong data-testid="text-merchant">{state.merchant?.name ?? "Not connected"}</strong></div>
            <div><span>Access expires</span><strong>{fmt(state.expiresAt)}</strong></div>
            <div><span>Last successful status refresh</span><strong>{fmt(state.lastCheckedAt)}</strong></div>
          </div>
          <div className="sq-readiness-grid" data-testid="section-square-readiness">
            <div><span>Square application credentials</span><strong>{state.configured ? "Configured" : "Missing configuration"}</strong><small>Application credentials are separate from seller authorization.</small></div>
            <div><span>Seller authorization</span><strong>{connected ? state.status.replaceAll("_", " ") : "Disconnected"}</strong><small>{connected ? `Authorized seller: ${state.merchant?.name ?? "Square seller"}` : "Connect the restaurant's own Square seller account to read loyalty data."}</small></div>
            <div><span>Webhook environment configuration</span><strong>{state.webhook.configured ? "URL and signing key present" : "Needs configuration"}</strong><small>A configured URL and key do not confirm a Square subscription is enabled.</small></div>
          </div>

          {state.error && <p className="error" role="alert">{state.error}</p>}
          {state.missingPermissions.length > 0 && (
            <div className="sq-callout sq-warn" data-testid="list-missing-permissions">
              <div><b>Missing permissions. Reconnect to grant:</b><ul>{state.missingPermissions.map((p) => <li key={p}><code>{p}</code></li>)}</ul></div>
            </div>
          )}

          <div className="sq-actions">
            <button type="button" className="primary" onClick={connect} disabled={blocked || anyBusy} data-testid="button-connect">
              {busy === "connect" ? "Opening Square…" : connected ? "Reconnect Square" : "Connect with Square"}
            </button>
            <button type="button" onClick={() => mutate("refresh", "refresh", "POST", {})} disabled={blocked || !connected || anyBusy} data-testid="button-refresh">
              {busy === "refresh" ? "Checking…" : "Refresh status"}
            </button>
            <button type="button" className="sq-danger" onClick={() => setConfirmOpen(true)} disabled={!connected || anyBusy} data-testid="button-disconnect">Disconnect</button>
          </div>

          {connected && state.merchant && (
            <fieldset className="sq-fieldset">
              <legend>Locations</legend>
              <label>
                Seller account
                <select value={state.merchant.id} disabled aria-describedby="sq-merchant-hint" data-testid="select-merchant">
                  <option value={state.merchant.id}>{state.merchant.name}</option>
                </select>
                <small id="sq-merchant-hint">Only the verified authorized seller is listed. To use a different account, reconnect.</small>
              </label>
              {activeLocations.length === 0 ? (
                <p className="muted">No active locations were verified for this seller.</p>
              ) : (
                <div className="sq-locations">
                  {activeLocations.map((l) => (
                    <label key={l.id} className="sq-location">
                      <input type="checkbox" checked={selected.includes(l.id)} disabled={anyBusy}
                        onChange={(ev) => setSelected((cur) => ev.target.checked ? [...cur, l.id] : cur.filter((x) => x !== l.id))}
                        data-testid={`checkbox-location-${l.id}`} />
                      <span>{l.name}<small>{l.id}</small></span>
                    </label>
                  ))}
                </div>
              )}
              <div className="sq-actions">
                <button type="button" className="primary" disabled={!dirty || anyBusy}
                  onClick={() => mutate("save", "selection", "PUT", { merchantId: state.merchant!.id, locationIds: selected, generation: state.generation })}
                  data-testid="button-save-locations">{busy === "save" ? "Saving…" : "Save locations"}</button>
              </div>
            </fieldset>
          )}

          <div className="sq-twocol">
            <div className="sq-box">
              <h3>Loyalty readiness <small>(read-only)</small></h3>
              <p><b data-testid="text-loyalty">{state.loyalty.status.replaceAll("_", " ")}</b></p>
              <p className="muted">Program: {state.loyalty.programId ?? "None found"} · Locations: {state.loyalty.locationIds.length}</p>
              <p className="muted">{env === "production" ? "Member app access: controlled by the live pilot below." : "Member rewards: not active."}</p>
            </div>
            <div className="sq-box">
              <h3>Granted permissions</h3>
              {state.permissions.length === 0 ? <p className="muted">None</p> : <div className="sq-chips">{state.permissions.map((p) => <code key={p}>{p}</code>)}</div>}
            </div>
          </div>

          <div className="sq-box sq-webhook-status" data-testid="section-square-webhook-status">
            <h3>Square webhook updates <small>(read-only invalidations)</small></h3>
            <p><b data-testid="text-square-webhook-status">
              {state.webhook.status === "receiving" ? "Signed notification received and stored"
                : state.webhook.status === "awaiting_first_delivery" ? "Configuration present; awaiting first signed notification"
                  : state.webhook.status === "storage_unavailable" ? "Event storage unavailable"
                    : "Webhook setup needed"}
            </b></p>
            {state.webhook.notificationUrl && <p className="muted">Notification URL: <code>{state.webhook.notificationUrl}</code></p>}
            <p className="muted">
              Last verified delivery: {fmt(state.webhook.lastReceivedAt)}
              {state.webhook.lastEventType ? ` · ${state.webhook.lastEventType}` : ""}
            </p>
            {state.webhook.missing.length > 0 && (
              <p className="muted">Add the missing webhook configuration through the secure environment settings: {state.webhook.missing.map((name) => <code key={name}>{name} </code>)}</p>
            )}
            <p className="muted">Last successful seller status refresh: {fmt(state.lastCheckedAt)}. A stored signed notification confirms the receiver accepted an event; it does not confirm the Square Developer Console subscription is currently enabled. Register the URL and event types there. Notifications only trigger a fresh Square read; Tenvo never applies points from an event.</p>
          </div>

          {env === "production" && connected && <SquarePilotPanel key={`pilot-${state.generation}`} />}

          {connected && state.merchant && state.selectedLocationIds.length > 0
            && ["available", "inactive"].includes(state.loyalty.status) && (
              <SquareLoyaltyView key={`${env}-${state.merchant.id}`} env={env} state={state} />
            )}
        </>
      ) : null}

      {actionError && <p className="error" role="alert" data-testid="text-action-error">{actionError}</p>}
      {notice && <p className="success" role="status">{notice}</p>}

      <div className="sq-share">
        <label htmlFor="sq-link">Panel link</label>
        <div><input id="sq-link" readOnly value={shareLink} data-testid="input-share-link" /><button type="button" onClick={copyLink} data-testid="button-copy-link">{copied ? "Copied" : "Copy"}</button></div>
      </div>

      {confirmOpen && state && (
        <div className="sq-modal" role="dialog" aria-modal="true" aria-labelledby="sq-dc-title">
          <section className="card">
            <h3 id="sq-dc-title">Disconnect {state.merchant?.name ?? "Square"} ({env})?</h3>
            <p>Tenvo will stop accessing this seller's Square data immediately. Revoking the permission in Square may also affect this app's access for this merchant elsewhere.</p>
            <p className="muted">Square program settings and data are not deleted.</p>
            {actionError && <p className="error" role="alert">{actionError}</p>}
            <div className="sq-actions">
              <button type="button" onClick={() => setConfirmOpen(false)} disabled={busy === "disconnect"}>Cancel</button>
              <button type="button" className="sq-danger" disabled={busy === "disconnect"}
                onClick={() => mutate("disconnect", "disconnect", "POST", { confirmed: true, generation: state.generation })}
                data-testid="button-confirm-disconnect">{busy === "disconnect" ? "Disconnecting…" : "Disconnect"}</button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
