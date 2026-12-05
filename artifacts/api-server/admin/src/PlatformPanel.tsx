/* Tenvo's client list (Service UI v2). Each client opens its own page (ClientPage) for modules, program
   settings and the owner's view; the list itself only summarises. */
import { useEffect, useState, type FormEvent } from "react";
import { Building2, Plus } from "lucide-react";
import { api } from "./api";
import { ClientPage, MODULES, type Client } from "./ClientPage";
import { Badge, Button, Card, EmptyState, Field, LoadingRows, Message, StatTile, errorText } from "./ui2";
import "./ui2/pages.css";
import "./ClientPage.css";

export function PlatformPanel({ onSelect, openClientId, onOpenClient }: {
  /** Called after switching into a workspace; `page` opens a specific page (default Today). */
  onSelect: (page?: "brand") => Promise<void>;
  /** The client page to show, or null for the list. Kept by the shell so "Exit owner view" can return here. */
  openClientId: string | null;
  onOpenClient: (id: string | null) => void;
}) {
  const [clients, setClients] = useState<Client[]>(), [error, setError] = useState(""), [ok, setOk] = useState(""), [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false), [name, setName] = useState(""), [slug, setSlug] = useState("");
  async function refresh() { const data = await api<{ tenants: Client[] }>("/api/platform/tenants"); setClients(data.tenants); }
  useEffect(() => { refresh().catch((e) => setError(errorText(e))); }, []);
  async function enter(id: string, viewAs?: "owner", page?: "brand") {
    await api("/api/staff/switch-tenant", { method: "POST", body: JSON.stringify(viewAs ? { tenantId: id, viewAs } : { tenantId: id }) });
    await onSelect(page);
  }
  async function create(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(""); setOk("");
    try { await api("/api/platform/tenants", { method: "POST", body: JSON.stringify({ name, slug }) }); setOk(`${name} added.`); setName(""); setSlug(""); setAdding(false); await refresh(); }
    catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }

  if (!clients) return error ? <Message>{error}</Message> : <LoadingRows label="Loading clients" />;
  const open = clients.find((c) => c.id === openClientId);
  if (open) return <ClientPage client={open} onBack={() => onOpenClient(null)} onChanged={refresh} onEnter={enter} />;

  const features = (c: Client) => {
    const names = MODULES.filter((m) => c.modules?.includes(m.key)).map((m) => m.label);
    if (c.cold_beer) names.push("Cold Beer Tracker");
    return names.length ? names.join(" · ") : "Core pages only";
  };
  const autoSlug = (v: string) => v.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return <div className="tv-pg tv-pg--wide">
    <div className="client-stats">
      <StatTile label="Clients" value={clients.length} />
      <StatTile label="Members" value={clients.reduce((n, c) => n + c.members, 0).toLocaleString()} />
      <StatTile label="Active memberships" value={clients.reduce((n, c) => n + c.memberships, 0).toLocaleString()} />
    </div>
    {error && <Message>{error}</Message>}
    {ok && <Message tone="ok">{ok}</Message>}
    <Card title="Clients" action={<Button size="sm" variant={adding ? "secondary" : "primary"} icon={adding ? undefined : <Plus size={16} aria-hidden />} onClick={() => setAdding(!adding)}>{adding ? "Cancel" : "Add client"}</Button>}>
      {adding && <form className="client-create" onSubmit={create}>
        <Field label="Business name" value={name} onChange={(e) => { const v = e.target.value; if (!slug || slug === autoSlug(name)) setSlug(autoSlug(v)); setName(v); }} required maxLength={100} />
        <Field label="Link name" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="my-business" pattern="[a-z0-9]+(-[a-z0-9]+)*" required maxLength={60} help="Lowercase letters, numbers and dashes. Used in the member page link." />
        <Button type="submit" variant="primary" disabled={busy}>{busy ? "Adding…" : "Add client"}</Button>
      </form>}
      {clients.length === 0 ? <EmptyState icon={<Building2 size={28} aria-hidden />} title="No clients yet" body="Add the first business to get started." />
        : <ul className="tv-pg-list">{clients.map((c) => <li key={c.id} data-testid={`client-row-${c.slug}`}>
          <button type="button" className="tv-pg-item tv-pg-item--top" onClick={() => onOpenClient(c.id)} data-testid={`button-manage-${c.slug}`}>
            <span className="tv-pg-item__main"><strong>{c.name}</strong><span>{c.slug} · {c.operating_mode === "club" ? "Club memberships" : "Memberships and rewards"} · {c.members.toLocaleString()} members · {c.staff} staff</span><span className="tv-pg-wrap">{features(c)}</span></span>
            <span />
            <span className="tv-pg-item__end">{c.status === "active" ? <Badge tone="success">Active</Badge> : <Badge>{c.status}</Badge>}</span>
          </button>
        </li>)}</ul>}
    </Card>
  </div>;
}
