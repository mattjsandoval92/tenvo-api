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
  Users,
} from "lucide-react";
import { LocationsPanel, MembersPanel, PlansPanel, ReportsPanel, SettingsPanel, StaffPanel } from "./Phase4Panels";
import { BrandPanel } from "./BrandPanel";

import {PlatformPanel} from "./PlatformPanel";

type Staff = { id: string; name: string; role: string };
type Session = { staff: Staff; tenantId: string | null };
type NavKey =
  | "overview"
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
  { key: "overview", label: "Overview", icon: LayoutDashboard },
  { key: "members", label: "Members", icon: Users },
  { key: "plans", label: "Plans", icon: CreditCard },
  { key: "locations", label: "Locations", icon: MapPin },
  { key: "catalog", label: "Catalog", icon: PackageOpen },
  { key: "events", label: "Events", icon: CalendarDays },
  { key: "staff", label: "Staff", icon: ShieldCheck },
  { key: "reports", label: "Reports", icon: BarChart3 },
  { key: "brand", label: "Brand", icon: Palette },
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
        <div className="wordmark">TENVO</div>
        <p className="eyebrow">OPERATIONS CONSOLE</p>
        <h1>Welcome back</h1>
        <p className="muted">Sign in with your staff account to manage your tenant.</p>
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
        <button className="primary">Add {noun.replace(/s$/, "")}</button>
      </div>
      {error ? <p className="error">{error}</p> : rows.length === 0 ? (
        <div className="empty"><PackageOpen size={28} /><h3>No {noun.toLowerCase()} yet</h3><p>Add the first record for this tenant.</p></div>
      ) : (
        <div className="table-list">{rows.map((row, index) => <pre key={String((row as { id?: string }).id ?? index)}>{JSON.stringify(row, null, 2)}</pre>)}</div>
      )}
    </section>
  );
}

function Reports() {
  const [result, setResult] = useState<unknown[]>([]);
  const [elapsed, setElapsed] = useState<number>();
  async function run() {
    const started = performance.now();
    const payload = await api<{ members: unknown[] }>(`/api/admin/reports/members-at-risk?start=2020-01-01T00:00:00.000Z&end=${encodeURIComponent(new Date().toISOString())}`);
    setElapsed(performance.now() - started);
    setResult(payload.members);
  }
  return (
    <section className="card">
      <div className="card-heading"><div><p className="eyebrow">RETENTION</p><h2>Members at risk</h2></div><button className="primary" onClick={run}>Run report</button></div>
      <div className="filters"><label>From<input type="date" defaultValue="2020-01-01" /></label><label>To<input type="date" defaultValue={new Date().toISOString().slice(0, 10)} /></label><button>Export CSV</button></div>
      <p className="muted">{elapsed === undefined ? "Choose a date range and run the report." : `${result.length} members · ${elapsed.toFixed(0)} ms`}</p>
    </section>
  );
}

function Placeholder({ title, description }: { title: string; description: string }) {
  return <section className="card"><p className="eyebrow">TENANT WORKSPACE</p><h2>{title}</h2><p className="muted">{description}</p><div className="empty"><Settings size={28} /><h3>Ready to configure</h3><p>All changes stay scoped to the active tenant.</p></div></section>;
}

export function App() {
  const [session, setSession] = useState<Session | null>();
  const [platform, setPlatform] = useState(true);
  const [active, setActive] = useState<NavKey>("overview");
  useEffect(() => { api<Session>("/api/staff/me").then(setSession).catch(() => setSession(null)); }, []);
  const activeLabel = useMemo(() => navigation.find((item) => item.key === active)!.label, [active]);
  if (session === undefined) return <main className="loading">Loading Tenvo…</main>;
  if (!session) return <Login onLogin={setSession} />;

  const showPlatform = session.staff.role === "platform_admin" && (platform || !session.tenantId);
  const content =
    showPlatform ? <PlatformPanel onSelect={async()=>{setSession(await api<Session>("/api/staff/me"));setPlatform(false);setActive("overview")}}/> :
    active === "catalog" ? <DataPanel endpoint="/api/admin/catalog" noun="Catalog" /> :
    active === "events" ? <DataPanel endpoint="/api/admin/events" noun="Events" /> :
    active === "reports" ? <ReportsPanel /> :
    active === "members" ? <MembersPanel /> :
    active === "plans" ? <PlansPanel /> :
    active === "locations" ? <LocationsPanel /> :
    active === "staff" ? <StaffPanel /> :
    active === "brand" ? <BrandPanel /> :
    active === "settings" ? <SettingsPanel /> :
    <section className="metric-grid"><div className="metric"><span>Active memberships</span><strong>—</strong><small>Connect reporting data</small></div><div className="metric"><span>Redemptions this month</span><strong>—</strong><small>Tenant scoped</small></div><div className="metric"><span>Revenue</span><strong>—</strong><small>Connected Stripe account</small></div></section>;

  return (
    <div className="shell">
      <aside>
        <div className="wordmark">TENVO</div>
        <nav>{session.staff.role === "platform_admin" && <button className={showPlatform?"active":""} onClick={()=>setPlatform(true)}><ShieldCheck size={17}/>All clients</button>}{navigation.map(({ key, label, icon: Icon }) => <button key={key} disabled={!session.tenantId} className={!showPlatform && active === key ? "active" : ""} onClick={() => {setActive(key);setPlatform(false)}}><Icon size={17} />{label}</button>)}</nav>
      </aside>
      <main>
        {session.staff.role === "platform_admin" && <div className="tenant-banner">Platform admin · Active tenant: {session.tenantId ?? "None selected"}</div>}
        <header><div><p className="eyebrow">TENVO ADMIN</p><h1>{showPlatform?"Platform overview":activeLabel}</h1></div><div className="user-chip"><span>{session.staff.name}</span><small>{session.staff.role}</small><button onClick={async()=>{await api("/api/staff/logout",{method:"POST"});setSession(null);setPlatform(true)}}>Sign out</button></div></header>
        <div key={session.tenantId || "platform"}>{content}</div>
      </main>
    </div>
  );
}