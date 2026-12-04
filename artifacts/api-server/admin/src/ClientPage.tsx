/* One client, as Tenvo manages it: what it has switched on, its program settings, and the pages its
   owner sees. "View as owner" opens the business exactly as the owner sees it, with changes refused by
   the server. "Open workspace" opens it with full platform access. */
import { useState } from "react";
import { ArrowLeft, Eye, LogIn } from "lucide-react";
import { api } from "./api";
import { ClientSettings } from "./ClientSettings";
import { buildNav, groupNav, type NavContext } from "./navigation";
import "./ClientPage.css";

export type Client = {
  id: string; name: string; slug: string; status: string;
  members: number; staff: number; memberships: number;
  cold_beer?: boolean; modules?: string[]; operating_mode?: "loyalty" | "club"; admin_sections?: string[] | null;
};

export const MODULES: Array<{ key: string; label: string; detail: string }> = [
  { key: "club", label: "Club memberships", detail: "Club billing and the member benefits set for this business." },
  { key: "points", label: "Loyalty points", detail: "Points page for staff and points in the member app." },
  { key: "square", label: "Square", detail: "Square connection and catalog pages." },
  { key: "shift4", label: "Shift4", detail: "POS connection page." },
];
// Pages a Cold Beer Tracker owner needs. Sent when the feature is switched on; cleared when it is switched off.
const COLD_BEER_SECTIONS = ["coldbeer", "members", "events", "push", "socials", "brand", "staff", "settings"];

export function ownerContext(c: Client): NavContext {
  return { role: "owner", club: c.operating_mode === "club", modules: c.modules ?? [], coldBeer: !!c.cold_beer, allowedSections: c.admin_sections ?? null };
}

export function ClientPage({ client: c, onBack, onChanged, onEnter }: {
  client: Client;
  onBack: () => void;
  onChanged: () => Promise<void>;
  onEnter: (id: string, viewAs?: "owner") => Promise<void>;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const active = c.status === "active";
  async function run(work: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await work(); await onChanged(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const setModule = (key: string, enabled: boolean) => run(() => api(`/api/platform/tenants/${c.id}/modules`, { method: "PUT", body: JSON.stringify({ [key]: { enabled } }) }));
  const setColdBeer = (enabled: boolean) => run(() => api(`/api/platform/tenants/${c.id}/cold-beer`, {
    method: "PUT", body: JSON.stringify({ enabled, capabilities: { directory: true, community: false }, adminSections: enabled ? COLD_BEER_SECTIONS : null }),
  }));
  const enter = (viewAs?: "owner") => { setBusy(true); setError(""); onEnter(c.id, viewAs).catch((e) => { setError((e as Error).message); setBusy(false); }); };
  const ownerMenu = groupNav(buildNav(ownerContext(c)), ownerContext(c));

  return <section className="client-page" data-testid={`client-page-${c.slug}`}>
    <button type="button" className="client-back" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" />All clients</button>
    <div className="client-head">
      <div>
        <h2>{c.name}</h2>
        <p className="muted">{c.slug} · {active ? "Active" : c.status} · {c.operating_mode === "club" ? "Club memberships" : "Memberships and rewards"}</p>
      </div>
      <div className="client-actions">
        <button type="button" disabled={busy || !active} onClick={() => enter("owner")} data-testid="button-view-as-owner"><Eye size={16} aria-hidden="true" />View as owner</button>
        <button type="button" className="primary" disabled={busy || !active} onClick={() => enter()} data-testid="button-open-workspace"><LogIn size={16} aria-hidden="true" />Open workspace</button>
      </div>
    </div>
    {error && <p role="alert" className="error">{error}</p>}

    <div className="metric-grid">
      <div className="metric"><span>Members</span><strong>{c.members}</strong></div>
      <div className="metric"><span>Staff</span><strong>{c.staff}</strong></div>
      <div className="metric"><span>Active memberships</span><strong>{c.memberships}</strong></div>
    </div>

    <div className="client-columns">
      <div className="client-main">
        <section className="card">
          <div className="card-heading"><div><p className="eyebrow">MODULES</p><h3>What this business has</h3></div></div>
          <ul className="client-modules">
            {MODULES.map((m) => <li key={m.key}>
              <label>
                <input type="checkbox" disabled={busy || !active} checked={!!c.modules?.includes(m.key)} onChange={(e) => setModule(m.key, e.target.checked)} data-testid={`module-${c.slug}-${m.key}`} />
                <span><strong>{m.label}</strong><small>{m.detail}</small></span>
              </label>
            </li>)}
            <li>
              <div className="client-feature">
                <span><strong>Cold Beer Tracker</strong><small>{c.cold_beer ? "On. The owner sees the tracker and the pages it needs." : "Off."}</small></span>
                <button type="button" disabled={busy || !active} onClick={() => setColdBeer(!c.cold_beer)} data-testid={`button-cold-beer-${c.slug}`}>{c.cold_beer ? "Turn off" : "Turn on"}</button>
              </div>
            </li>
          </ul>
        </section>

        <section className="card">
          <div className="card-heading"><div><p className="eyebrow">PROGRAM</p><h3>Program settings</h3></div></div>
          <ClientSettings key={c.id} clientId={c.id} clientName={c.name} onSaved={() => { onChanged().catch(() => undefined); }} />
        </section>
      </div>

      <aside className="card client-owner-view" aria-labelledby="owner-menu-heading">
        <p className="eyebrow">OWNER VIEW</p>
        <h3 id="owner-menu-heading">Pages the owner sees</h3>
        <p className="muted">Follows the modules and program on this page.</p>
        {ownerMenu.map((g) => <div key={g.key} className="client-owner-group">
          <p className="nav-group-label">{g.label}</p>
          <ul>{g.items.map((i) => <li key={i.key}>{i.label}</li>)}</ul>
        </div>)}
        <button type="button" disabled={busy || !active} onClick={() => enter("owner")}><Eye size={16} aria-hidden="true" />View as owner</button>
      </aside>
    </div>
  </section>;
}
