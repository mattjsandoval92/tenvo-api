/* One client, as Tenvo manages it: what it has switched on, its program settings, and the places its
   owner sees. "View as owner" opens the business exactly as the owner sees it, with changes refused by
   the server. "Open workspace" opens it with full platform access. Service UI v2. */
import { useState, type FormEvent } from "react";
import { Eye, LogIn, Mail, Palette } from "lucide-react";
import { api } from "./api";
import { ClientSettings } from "./ClientSettings";
import { buildNav, buildPlaces, TAB_LABEL, type NavContext } from "./navigation";
import { Badge, BackLink, Button, Card, Field, Message, StatTile, errorText } from "./ui2";
import "./ui2/pages.css";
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
  { key: "shopify", label: "Shopify", detail: "Shop tab under Today: the owner connects their store and sees its sales, best sellers and recent orders." },
];
// Pages a Cold Beer Tracker owner needs. Sent when the feature is switched on; cleared when it is switched off.
const COLD_BEER_SECTIONS = ["overview", "coldbeer", "members", "events", "push", "socials", "brand", "staff", "settings"];

export function ownerContext(c: Client): NavContext {
  return { role: "owner", club: c.operating_mode === "club", modules: c.modules ?? [], coldBeer: !!c.cold_beer, allowedSections: c.admin_sections ?? null };
}

export function ClientPage({ client: c, onBack, onChanged, onEnter }: {
  client: Client;
  onBack: () => void;
  onChanged: () => Promise<void>;
  onEnter: (id: string, viewAs?: "owner", page?: "brand") => Promise<void>;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const active = c.status === "active";
  async function run(work: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await work(); await onChanged(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  const setModule = (key: string, enabled: boolean) => run(() => api(`/api/platform/tenants/${c.id}/modules`, { method: "PUT", body: JSON.stringify({ [key]: { enabled } }) }));
  const setColdBeer = (enabled: boolean) => run(() => api(`/api/platform/tenants/${c.id}/cold-beer`, {
    method: "PUT", body: JSON.stringify({ enabled, capabilities: { directory: true, community: false }, adminSections: enabled ? COLD_BEER_SECTIONS : null }),
  }));
  const enter = (viewAs?: "owner", page?: "brand") => { setBusy(true); setError(""); onEnter(c.id, viewAs, page).catch((e) => { setError(errorText(e)); setBusy(false); }); };
  const ctx = ownerContext(c);
  const places = buildPlaces(buildNav(ctx), ctx).filter((p) => p.key !== "tenvo");

  return <section className="tv-pg tv-pg--wide client-page" data-testid={`client-page-${c.slug}`}>
    <BackLink label="All clients" onClick={onBack} />
    <div className="tv-pg-head">
      <div>
        <h2>{c.name}</h2>
        <p className="tv-pg-sub">{c.slug} · {c.operating_mode === "club" ? "Club memberships" : "Memberships and rewards"}</p>
      </div>
      <div className="tv-pg-actions">
        {!active && <Badge>{c.status}</Badge>}
        <Button icon={<Eye size={16} aria-hidden />} disabled={busy || !active} onClick={() => enter("owner")} data-testid="button-view-as-owner">View as owner</Button>
        <Button variant="primary" icon={<LogIn size={16} aria-hidden />} disabled={busy || !active} onClick={() => enter()} data-testid="button-open-workspace">Open workspace</Button>
      </div>
    </div>
    {error && <Message>{error}</Message>}

    <div className="client-stats">
      <StatTile label="Members" value={c.members.toLocaleString()} />
      <StatTile label="Staff" value={c.staff.toLocaleString()} />
      <StatTile label="Active memberships" value={c.memberships.toLocaleString()} />
    </div>

    <div className="client-columns">
      <div className="client-main">
        <Card title="Modules">
          <ul className="tv-pg-list">
            {MODULES.map((m) => <li key={m.key}>
              <label className="tv-pg-item client-module">
                <span className="tv-pg-item__main"><strong>{m.label}</strong><span className="tv-pg-wrap">{m.detail}</span></span><span />
                <span className="tv-pg-item__end"><input type="checkbox" className="tv-pg-switch" role="switch" aria-checked={!!c.modules?.includes(m.key)} disabled={busy || !active} checked={!!c.modules?.includes(m.key)} onChange={(e) => setModule(m.key, e.target.checked)} data-testid={`module-${c.slug}-${m.key}`} /></span>
              </label>
            </li>)}
            <li><div className="tv-pg-item tv-pg-item--static">
              <span className="tv-pg-item__main"><strong>Cold Beer Tracker</strong><span className="tv-pg-wrap">{c.cold_beer ? "On. The owner sees Bars and the pages it needs." : "Off."}</span></span><span />
              <span className="tv-pg-item__end"><Button size="sm" disabled={busy || !active} onClick={() => setColdBeer(!c.cold_beer)} data-testid={`button-cold-beer-${c.slug}`}>{c.cold_beer ? "Turn off" : "Turn on"}</Button></span>
            </div></li>
          </ul>
        </Card>
        <InviteOwner clientId={c.id} clientName={c.name} disabled={!active} onInvited={() => { onChanged().catch(() => undefined); }} />
        <Card title="App design" action={<Button size="sm" icon={<Palette size={16} aria-hidden />} disabled={busy || !active} onClick={() => enter(undefined, "brand")} data-testid="button-app-design">Edit app design</Button>}>
          <p className="tv-pg-note tv-pg-pad">Colours, type, logos and the app icon for this business's member app. Only Tenvo can change these; owners don't see this page.</p>
        </Card>
        <Card title="Program settings">
          <ClientSettings key={c.id} clientId={c.id} clientName={c.name} onSaved={() => { onChanged().catch(() => undefined); }} />
        </Card>
      </div>

      <aside className="client-owner-view" aria-labelledby="owner-menu-heading">
        <Card title={<span id="owner-menu-heading">What the owner sees</span>}>
          <div className="tv-pg-form">
            <p className="tv-pg-note">Their places and tabs, from the modules and program on this page.</p>
            <ul className="client-places">{places.map((p) => { const Icon = p.icon; return <li key={p.key}>
              <strong><Icon size={16} aria-hidden />{p.label}</strong>
              {p.pages.length > 1 && <span>{p.pages.map((i) => TAB_LABEL[i.key] ?? i.label).join(" · ")}</span>}
            </li>; })}</ul>
            <Button block icon={<Eye size={16} aria-hidden />} disabled={busy || !active} onClick={() => enter("owner")}>View as owner</Button>
          </div>
        </Card>
      </aside>
    </div>
  </section>;
}

/** Emails a one-time set-password link to the business's owner (POST /platform/tenants/:id/invite-owner). */
function InviteOwner({ clientId, clientName, disabled, onInvited }: { clientId: string; clientName: string; disabled: boolean; onInvited: () => void }) {
  const [name, setName] = useState(""), [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [ok, setOk] = useState("");
  async function send(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setOk("");
    try {
      const r = await api<{ staffId: string; created: boolean; email: string }>(`/api/platform/tenants/${clientId}/invite-owner`, { method: "POST", body: JSON.stringify({ name: name.trim(), email: email.trim() }) });
      setOk(r.created ? `Invite sent to ${r.email}. The link works for 7 days.` : `New invite sent to ${r.email}. The earlier link no longer works.`);
      setName(""); setEmail(""); onInvited();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return <Card title="Invite owner">
    <form className="tv-pg-form" onSubmit={send} data-testid="form-invite-owner">
      <p className="tv-pg-note">Emails the owner of {clientName} a link to set their password and sign in. Sending again replaces the earlier link.</p>
      <div className="tv-pg-grid2">
        <Field label="Owner's name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={160} autoComplete="off" disabled={disabled || busy} />
        <Field label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="off" disabled={disabled || busy} />
      </div>
      {error && <Message>{error}</Message>}
      {ok && <Message tone="ok">{ok}</Message>}
      <div className="tv-pg-actions"><Button type="submit" variant="primary" icon={<Mail size={16} aria-hidden />} disabled={disabled || busy || name.trim().length < 1 || !email.trim()} data-testid="button-invite-owner">{busy ? "Sending…" : "Send invite"}</Button></div>
    </form>
  </Card>;
}
