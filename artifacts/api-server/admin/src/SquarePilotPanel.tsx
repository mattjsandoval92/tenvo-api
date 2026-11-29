import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { api } from "./api";

type EligibilityStatus = "eligible" | "not_enabled" | "member_inactive" | "phone_verification_required" | "square_unavailable";
export type PilotState = {
  environment: "production";
  enabled: boolean;
  updatedAt: string | null;
  updatedByName: string | null;
  maxTesters: number;
  readiness: {
    squareConnected: boolean;
    loyaltyReadGranted: boolean;
    locationSelected: boolean;
    programStatus: string;
    lastStatusCheckAt: string | null;
    webhookStatus: string;
    lastWebhookAt: string | null;
    ready: boolean;
  };
  testers: Array<{
    memberId: string;
    name: string;
    phoneLastFour: string | null;
    phoneVerified: boolean;
    memberStatus: string;
    addedAt: string | null;
    eligibility: EligibilityStatus;
  }>;
};
type Candidate = { id: string; name: string; phone: string | null; phoneVerified: boolean; status: string };
type MatchResult = { kind: "ok"; balance: number; lifetime: number | null } | { kind: "error"; message: string };

const BASE = "/api/admin/integrations/square/production";
const STATUS_LABEL: Record<EligibilityStatus, string> = {
  eligible: "Can see Square balance",
  not_enabled: "Waiting for pilot to be turned on",
  member_inactive: "Member account inactive",
  phone_verification_required: "Needs a verified phone",
  square_unavailable: "Square connection not ready",
};
const when = (value: string | null) => value ? new Date(value).toLocaleString() : "Never";

export function SquarePilotPanel() {
  const [state, setState] = useState<PilotState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState<boolean | null>(null);
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [matches, setMatches] = useState<Record<string, MatchResult | "checking">>({});
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    try {
      const s = await api<PilotState>(`${BASE}/pilot`);
      if (id === reqId.current) { setState(s); setError(""); }
    } catch (e) {
      if (id === reqId.current) setError(e instanceof Error ? e.message : "Unable to load the pilot");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(kind: string, fn: () => Promise<PilotState>) {
    setBusy(kind); setError("");
    try { setState(await fn()); } catch (e) { setError(e instanceof Error ? e.message : "The change did not save"); }
    finally { setBusy(""); }
  }
  const toggle = (enabled: boolean) => run("toggle", async () => {
    const s = await api<PilotState>(`${BASE}/pilot`, { method: "PUT", body: JSON.stringify({ enabled }) });
    setConfirm(null);
    return s;
  });
  const add = (memberId: string) => run("add:" + memberId, () =>
    api<PilotState>(`${BASE}/pilot/testers`, { method: "POST", body: JSON.stringify({ memberId }) }));
  const remove = (memberId: string) => run("remove:" + memberId, () =>
    api<PilotState>(`${BASE}/pilot/testers/${encodeURIComponent(memberId)}`, { method: "DELETE" }));

  async function search(event: FormEvent) {
    event.preventDefault();
    setBusy("search"); setError("");
    try {
      const r = await api<{ results: Candidate[] }>(`${BASE}/loyalty/member-search`, { method: "POST", body: JSON.stringify({ query: query.trim() }) });
      setCandidates(r.results);
    } catch (e) { setError(e instanceof Error ? e.message : "Search failed"); }
    finally { setBusy(""); }
  }
  async function checkMatch(memberId: string) {
    setMatches((m) => ({ ...m, [memberId]: "checking" }));
    try {
      const r = await api<{ account: { balance: number; lifetimePoints: number | null } }>(`${BASE}/loyalty/lookup`, {
        method: "POST", body: JSON.stringify({ memberId }),
      });
      setMatches((m) => ({ ...m, [memberId]: { kind: "ok", balance: r.account.balance, lifetime: r.account.lifetimePoints } }));
    } catch (e) {
      setMatches((m) => ({ ...m, [memberId]: { kind: "error", message: e instanceof Error ? e.message : "Square lookup failed" } }));
    }
  }

  if (!state) return (
    <div className="sq-box" data-testid="section-square-pilot">
      <h3>Live Square Loyalty pilot</h3>
      {error ? <p className="error" role="alert">{error}</p> : <p className="muted">Loading pilot settings…</p>}
    </div>
  );
  const listed = new Set(state.testers.map((t) => t.memberId));
  const r = state.readiness;

  return (
    <div className="sq-box sq-pilot" data-testid="section-square-pilot">
      <div className="sq-pilot-head">
        <div>
          <h3>Live Square Loyalty pilot</h3>
          <p className="muted">Only members on this list see their own Square Loyalty balance, reward tiers and recent activity in the app after normal SMS sign-in. Everyone else sees nothing new. Points are still earned and redeemed only at the Square register.</p>
        </div>
        <span className={`sq-pilot-pill ${state.enabled ? "on" : "off"}`} data-testid="text-pilot-status">{state.enabled ? "Pilot on" : "Pilot off"}</span>
      </div>

      <div className="sq-readiness-grid">
        <div><span>Square connection</span><strong>{r.squareConnected ? "Connected" : "Not connected"}</strong><small>Loyalty read {r.loyaltyReadGranted ? "granted" : "missing"} · location {r.locationSelected ? "selected" : "not selected"}</small></div>
        <div><span>Loyalty program</span><strong>{r.programStatus.replaceAll("_", " ")}</strong><small>Last status check {when(r.lastStatusCheckAt)}</small></div>
        <div><span>Live updates</span><strong>{r.webhookStatus.replaceAll("_", " ")}</strong><small>Last signed Square notification {when(r.lastWebhookAt)}</small></div>
      </div>

      <div className="sq-actions">
        {state.enabled
          ? <button type="button" className="sq-danger" disabled={!!busy} onClick={() => setConfirm(false)} data-testid="button-pilot-off">Turn pilot off</button>
          : <button type="button" className="primary" disabled={!!busy || !r.ready} onClick={() => setConfirm(true)} data-testid="button-pilot-on">Turn pilot on</button>}
        <span className="muted sq-pilot-meta">{state.testers.length}/{state.maxTesters} testers{state.updatedAt ? ` · changed ${when(state.updatedAt)}${state.updatedByName ? ` by ${state.updatedByName}` : ""}` : ""}</span>
      </div>
      {!r.ready && !state.enabled && <p className="muted">The pilot can be turned on once Square is connected with Loyalty read access and a location is selected.</p>}

      <h4>Testers</h4>
      {state.testers.length === 0 ? <p className="muted" data-testid="text-no-testers">No testers yet. Add members below once the tester list is confirmed.</p> : (
        <ul className="sq-pilot-list">
          {state.testers.map((t) => {
            const match = matches[t.memberId];
            return (
              <li key={t.memberId} data-testid={`row-pilot-tester-${t.memberId}`}>
                <div>
                  <strong>{t.name}</strong>
                  <small>{t.phoneLastFour ? `Phone ending ${t.phoneLastFour}` : "No verified phone"} · {STATUS_LABEL[t.eligibility]}</small>
                  {match === "checking" && <small>Checking Square…</small>}
                  {match && match !== "checking" && (match.kind === "ok"
                    ? <small className="sq-pilot-ok">Square account found · {match.balance} points{match.lifetime !== null ? ` (${match.lifetime} lifetime)` : ""}</small>
                    : <small className="sq-pilot-bad">{match.message}</small>)}
                </div>
                <div className="sq-actions">
                  <button type="button" disabled={!t.phoneVerified || match === "checking"} onClick={() => checkMatch(t.memberId)} data-testid={`button-check-${t.memberId}`}>Check Square match</button>
                  <button type="button" className="sq-danger" disabled={!!busy} onClick={() => remove(t.memberId)} data-testid={`button-remove-${t.memberId}`}>{busy === "remove:" + t.memberId ? "Removing…" : "Remove"}</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <form className="sq-pilot-search" onSubmit={search}>
        <label htmlFor="sq-pilot-q">Add a tester</label>
        <div>
          <input id="sq-pilot-q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Member phone, full email or name" data-testid="input-pilot-search" />
          <button type="submit" disabled={query.trim().length < 2 || !!busy} data-testid="button-pilot-search">{busy === "search" ? "Searching…" : "Search"}</button>
        </div>
      </form>
      {candidates && (candidates.length === 0 ? <p className="muted">No members matched.</p> : (
        <ul className="sq-pilot-list">
          {candidates.map((c) => (
            <li key={c.id}>
              <div><strong>{c.name}</strong><small>{c.phoneVerified ? "Verified phone" : "Phone not verified"} · {c.status}</small></div>
              <div className="sq-actions">
                {listed.has(c.id) ? <span className="muted">On the list</span>
                  : <button type="button" disabled={!!busy} onClick={() => add(c.id)} data-testid={`button-add-${c.id}`}>{busy === "add:" + c.id ? "Adding…" : "Add to pilot"}</button>}
              </div>
            </li>
          ))}
        </ul>
      ))}
      {error && <p className="error" role="alert">{error}</p>}

      {confirm !== null && (
        <div className="sq-modal" role="dialog" aria-modal="true" aria-labelledby="sq-pilot-title">
          <section className="card">
            <h3 id="sq-pilot-title">{confirm ? "Turn the pilot on?" : "Turn the pilot off?"}</h3>
            <p>{confirm
              ? `The ${state.testers.length} listed tester${state.testers.length === 1 ? "" : "s"} will see their own Square Loyalty balance in the app. Nobody else is affected, and nothing changes in Square.`
              : "Testers will stop seeing Square Loyalty in the app right away. Their Square points and rewards are not changed."}</p>
            <div className="sq-actions">
              <button type="button" onClick={() => setConfirm(null)} disabled={busy === "toggle"}>Cancel</button>
              <button type="button" className={confirm ? "primary" : "sq-danger"} disabled={busy === "toggle"} onClick={() => toggle(confirm)} data-testid="button-confirm-pilot">
                {busy === "toggle" ? "Saving…" : confirm ? "Turn on" : "Turn off"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
