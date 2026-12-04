/* Tenvo's client list. Each client opens its own page (ClientPage) for modules, program settings and
   the owner's view; the list itself only summarises. */
import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { ClientPage, MODULES, type Client } from "./ClientPage";

export function PlatformPanel({ onSelect, openClientId, onOpenClient }: {
  onSelect: () => Promise<void>;
  /** The client page to show, or null for the list. Kept by the shell so "Exit owner view" can return here. */
  openClientId: string | null;
  onOpenClient: (id: string | null) => void;
}) {
  const [clients, setClients] = useState<Client[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false), [loaded, setLoaded] = useState(false);
  const [name, setName] = useState(""), [slug, setSlug] = useState("");
  async function refresh() { const data = await api<{ tenants: Client[] }>("/api/platform/tenants"); setClients(data.tenants); setLoaded(true); }
  useEffect(() => { refresh().catch((e) => setError(e.message)); }, []);
  async function enter(id: string, viewAs?: "owner") {
    await api("/api/staff/switch-tenant", { method: "POST", body: JSON.stringify(viewAs ? { tenantId: id, viewAs } : { tenantId: id }) });
    await onSelect();
  }
  async function create(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try { await api("/api/platform/tenants", { method: "POST", body: JSON.stringify({ name, slug }) }); setName(""); setSlug(""); await refresh(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const open = clients.find((c) => c.id === openClientId);
  if (open) return <ClientPage client={open} onBack={() => onOpenClient(null)} onChanged={refresh} onEnter={enter} />;
  if (openClientId && !loaded) return <p className="muted">Loading…</p>;

  const moduleNames = (c: Client) => {
    const names = MODULES.filter((m) => c.modules?.includes(m.key)).map((m) => m.label);
    if (c.cold_beer) names.push("Cold Beer Tracker");
    return names.length ? names.join(" · ") : "Core pages";
  };
  return <section>
    <div className="metric-grid">
      <div className="metric"><span>Clients</span><strong>{loaded ? clients.length : "—"}</strong></div>
      <div className="metric"><span>Members</span><strong>{loaded ? clients.reduce((n, c) => n + c.members, 0) : "—"}</strong></div>
      <div className="metric"><span>Active memberships</span><strong>{loaded ? clients.reduce((n, c) => n + c.memberships, 0) : "—"}</strong></div>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    <section className="card">
      <div className="card-heading"><div><p className="eyebrow">TENVO PLATFORM</p><h2>Client workspaces</h2></div><button disabled={busy} onClick={() => refresh().catch((e) => setError(e.message))}>Refresh</button></div>
      {loaded && !clients.length && <p className="muted">No clients yet. Add the first one below.</p>}
      <ul className="client-list">{clients.map((c) => <li key={c.id} data-testid={`client-row-${c.slug}`}>
        <div>
          <h3>{c.name}</h3>
          <p className="muted">{c.slug} · {c.status === "active" ? (c.operating_mode === "club" ? "Club memberships" : "Memberships and rewards") : c.status} · {c.members} members · {c.staff} staff</p>
          <p>{moduleNames(c)}</p>
        </div>
        <div className="client-list-actions">
          <button type="button" className="primary" onClick={() => onOpenClient(c.id)} data-testid={`button-manage-${c.slug}`}>Manage</button>
        </div>
      </li>)}</ul>
    </section>
    <section className="card"><h2>Add a client</h2><form className="platform-create" onSubmit={create}><label>Business name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} /></label><label>Client slug<input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="second-test-client" pattern="[a-z0-9]+(-[a-z0-9]+)*" required maxLength={60} /></label><button className="primary" disabled={busy}>Create workspace</button></form></section>
  </section>;
}
