import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  BarChart3,
  CalendarDays,
  CreditCard,
  LayoutDashboard,
  MapPin,
  PackageOpen,
  Palette,
  Settings,
  ShieldCheck,
  Users, Sun, Moon, ChevronRight, Monitor, LogOut, ScanLine,
} from "lucide-react";
import { LocationsPanel, MembersPanel, PlansPanel, ReportsPanel, SettingsPanel, StaffPanel } from "./Phase4Panels";
import { BrandPanel } from "./BrandPanel";

import {RedemptionPanel} from "./RedemptionPanel";
import {OverviewPanel} from "./OverviewPanel";
import {PlatformPanel} from "./PlatformPanel";

import { Shift4Panel } from "./Shift4Panel";

type Staff = { id: string; name: string; role: string };
type Session = { staff: Staff; tenantId: string | null };
type NavKey =
  | "integrations"
  | "overview"
  | "redeem"
  | "members"
  | "plans"
  | "locations"
  | "catalog"
  | "events"
  | "staff"
  | "reports"
  | "brand"
  | "settings";

const navigation: Array<{ key: NavKey; label: string; icon: typeof Users }> = [
  { key: "integrations", label: "POS connection", icon: Settings },
  { key: "overview", label: "Overview", icon: LayoutDashboard },
  { key: "redeem", label: "Lookup & redeem", icon: ScanLine },
  { key: "members", label: "Members", icon: Users },
  { key: "plans", label: "Memberships", icon: CreditCard },
  { key: "locations", label: "Locations", icon: MapPin },
  { key: "catalog", label: "Catalog", icon: PackageOpen },
  { key: "events", label: "Events", icon: CalendarDays },
  { key: "staff", label: "Staff", icon: ShieldCheck },
  { key: "reports", label: "Reports", icon: BarChart3 },
  { key: "brand", label: "App content", icon: Palette },
  { key: "settings", label: "Tenant settings", icon: Settings },
];

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...init?.headers },
    ...init,
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const error = new Error(payload.message ?? `Request failed (${response.status})`) as Error & { payload?: Record<string, unknown> };
    error.payload = payload;
    throw error;
  }
  return response.status === 204 ? ({} as T) : response.json();
}

function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/staff/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      onLogin(await api<Session>("/api/staff/me"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Sign in failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="login-card">
        <div className="wordmark">tenvo<sup>®</sup></div>
        <p className="eyebrow">YOUR TENVO WORKSPACE</p>
        <h1>Welcome back</h1>
        <p className="muted">Owners, staff, and platform admins sign in here.</p>
        <form onSubmit={submit}>
          <label>Email<input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
          <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
          {error && <p className="error">{error}</p>}
          <button className="primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>
      </section>
    </main>
  );
}

function DataPanel({ endpoint, noun }: { endpoint: string; noun: string }) {
  const [data, setData] = useState<Record<string, unknown[]>>({});
  const [error, setError] = useState("");
  useEffect(() => {
    api<Record<string, unknown[]>>(endpoint).then(setData).catch((cause) => setError(cause.message));
  }, [endpoint]);
  const rows = Object.values(data)[0] ?? [];
  return (
    <section className="card">
      <div className="card-heading">
        <div><p className="eyebrow">TENANT DATA</p><h2>{noun}</h2></div>
        <small>Content records</small>
      </div>
      {error ? <p className="error">{error}</p> : rows.length === 0 ? (
        <div className="empty"><PackageOpen size={28} /><h3>No {noun.toLowerCase()} yet</h3><p>Add the first record for this tenant.</p></div>
      ) : (
        <div className="table-list">{rows.map((row, index) => <pre key={String((row as { id?: string }).id ?? index)}>{JSON.stringify(row, null, 2)}</pre>)}</div>
      )}
    </section>
  );
}

export function App() {
  const [dark, setDark] = useState(() => localStorage.getItem("tenvo-admin-appearance") !== "light");
  const [tenantName, setTenantName] = useState("Workspace");
  useEffect(() => { document.documentElement.classList.toggle("dark", dark); localStorage.setItem("tenvo-admin-appearance", dark ? "dark" : "light"); }, [dark]);
  const [session, setSession] = useState<Session | null>();
  const [platform, setPlatform] = useState(true);
  const [active, setActive] = useState<NavKey>("overview");
  useEffect(() => { api<Session>("/api/staff/me").then(setSession).catch(() => setSession(null)); }, []);
  useEffect(() => {
    setTenantName("Workspace");
    let current = true;
    if (session?.tenantId) api<{tenant:{name:string}}>("/api/admin/overview").then(d=>{if(current)setTenantName(d.tenant.name)}).catch(()=>{});
    return ()=>{current=false};
  }, [session?.tenantId]);
  useEffect(()=>{if(session?.staff.role === "staff")setActive("redeem")},[session?.staff.role]);
  const activeLabel = useMemo(() => navigation.find((item) => item.key === active)!.label, [active]);
  if (session === undefined) return <main className="loading">Loading Tenvo…</main>;
  if (!session) return <Login onLogin={setSession} />;

  const showPlatform = session.staff.role === "platform_admin" && (platform || !session.tenantId);
  const content =
    showPlatform ? <PlatformPanel onSelect={async()=>{setSession(await api<Session>("/api/staff/me"));setPlatform(false);setActive("overview")}}/> :
    (active === "redeem" || session.staff.role === "staff") ? <RedemptionPanel/> :
    active === "integrations" ? <Shift4Panel /> :
    active === "catalog" ? <DataPanel endpoint="/api/admin/catalog" noun="Catalog" /> :
    active === "events" ? <DataPanel endpoint="/api/admin/events" noun="Events" /> :
    active === "reports" ? <ReportsPanel /> :
    active === "members" ? <MembersPanel /> :
    active === "plans" ? <PlansPanel /> :
    active === "locations" ? <LocationsPanel /> :
    active === "staff" ? <StaffPanel /> :
    active === "brand" ? <BrandPanel /> :
    active === "settings" ? <SettingsPanel /> :
    <OverviewPanel onMembers={()=>setActive("members")} onBrand={()=>setActive("brand")} />;

  return (
    <div className="admin-app">
      <div className="app-topbar"><a className="wordmark" href="/admin/">tenvo<sup>®</sup></a><span className="workspace-pill"><Monitor size={18}/>{showPlatform ? "Super admin" : "Owner dashboard"}</span><span className="connection-label"><i/>Hosted workspace</span></div>
      <div className="shell">
      <aside className="workspace-sidebar">
        <div className="workspace-identity"><div className="workspace-avatar">{showPlatform ? "T" : tenantName.slice(0,2).toUpperCase()}</div><div><strong>{showPlatform?"Tenvo platform":tenantName}</strong><small>{showPlatform?"All client workspaces":"Client workspace"}</small></div></div>
        <p className="nav-caption">WORKSPACE</p>
        <nav aria-label="Workspace">{session.staff.role === "platform_admin" && <button className={showPlatform?"active":""} onClick={()=>setPlatform(true)}><ShieldCheck size={20}/><span>All clients</span></button>}{navigation.filter(item=>session.staff.role!=="staff" || item.key==="redeem").map(({ key, label, icon: Icon }) => <button key={key} disabled={!session.tenantId} className={!showPlatform && active === key ? "active" : ""} onClick={() => {setActive(key);setPlatform(false)}}><Icon size={20} /><span>{label}</span></button>)}</nav>
        <div className="sidebar-footer"><strong>{session.staff.name}</strong><small>{session.staff.role.replaceAll("_"," ")}</small><button onClick={async()=>{await api("/api/staff/logout",{method:"POST"});setSession(null);setPlatform(true)}}><LogOut size={16}/>Sign out</button></div>
      </aside>
      <div className="workspace-main">
        <div className="workspace-toolbar"><span>Workspace <ChevronRight size={16}/> <b>{showPlatform?"All clients":activeLabel}</b></span><button onClick={()=>setDark(!dark)}>{dark?<Sun size={18}/>:<Moon size={18}/>} {dark?"Light mode":"Dark mode"}</button></div>
        <main>
          <header><div><p className="eyebrow">{showPlatform?"TENVO PLATFORM":tenantName.toUpperCase()}</p><h1>{showPlatform?"Your client community.":active==="overview"?"Welcome back.":activeLabel}</h1><p className="muted page-description">{showPlatform?"Manage every brand from one place.":active==="overview"?"Here’s how your membership community is doing.":"Manage your workspace."}</p></div></header>
          <div key={session.tenantId || "platform"}>{content}</div>
          <footer className="workspace-footer"><span><i/>Connected to hosted backend</span><span>{showPlatform?"Platform access":"Tenant-scoped workspace"}</span></footer>
        </main>
      </div>
      </div>
    </div>
  );
}
