import { PushPanel } from "./PushPanel";
import { PolicyLinks } from "./PolicyLinks";
import {StaffPwa} from "./StaffPwa";
import { ColdBeerPanel } from "./ColdBeerPanel";
import { useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  Camera,
  CalendarDays,
  CreditCard,
  LayoutDashboard,
  MapPin,
  PackageOpen,
  Palette,
  Settings,
  ShieldCheck,
  Users, Sun, Moon, ChevronRight, Monitor, LogOut, ScanLine, Terminal, Star, Beer, Link2,
} from "lucide-react";
import { PosTestConsole } from "./PosTestConsole";
import { LocationsPanel, MembersPanel, PlansPanel, ReportsPanel, SettingsPanel, StaffPanel } from "./Phase4Panels";
import { BrandPanel } from "./BrandPanel";

import {RedemptionPanel} from "./RedemptionPanel";
import {OverviewPanel} from "./OverviewPanel";
import {PlatformPanel} from "./PlatformPanel";

import { Shift4Panel } from "./Shift4Panel";
import { SquarePanel } from "./SquarePanel";
import { PointsPanel } from "./PointsPanel";

import { AttendancePanel, AttendanceReport, ClubTiersPanel } from "./ClubPanels";
import { MemberPage } from "./MemberPage";
import { AuthView } from "./AuthView";
import { api, type Session } from "./api";
import { EventsPanel } from "./EventsPanel";
import { SocialsPanel } from "./SocialsPanel";

type NavKey =
  | "integrations"
  | "overview"
  | "redeem"
  | "points"
  | "members"
  | "plans"
  | "locations"
  | "catalog"
  | "push"
  | "events"
  | "staff"
  | "reports"
  | "brand"
  | "socials"
  | "settings"
  | "pos-test" | "coldbeer" | "checkin" | "clubtiers" | "attendance" | "square";

const navigation: Array<{ key: NavKey; label: string; icon: any }> = [
  { key: "coldbeer", label: "Cold Beer Tracker", icon: Beer },
  { key: "checkin", label: "Check-in", icon: ScanLine },
  { key: "clubtiers", label: "Club tiers", icon: CreditCard },
  { key: "attendance", label: "Attendance", icon: BarChart3 },
  { key: "integrations", label: "POS connection", icon: Settings },
  { key: "square", label: "Square connection", icon: Link2 },
  { key: "overview", label: "Overview", icon: LayoutDashboard },
  { key: "redeem", label: "Lookup & redeem", icon: ScanLine },
  { key: "points", label: "Points (Hammer)", icon: Star },
  { key: "members", label: "Members", icon: Users },
  { key: "plans", label: "Memberships", icon: CreditCard },
  { key: "locations", label: "Locations", icon: MapPin },
  { key: "catalog", label: "Catalog", icon: PackageOpen },
  { key: "push", label: "Announcements", icon: CalendarDays },
  { key: "events", label: "Events", icon: CalendarDays },
  { key: "staff", label: "Staff", icon: ShieldCheck },
  { key: "reports", label: "Reports", icon: BarChart3 },
  { key: "brand", label: "App content", icon: Palette },
  { key: "socials", label: "Socials", icon: Camera },
  { key: "settings", label: "Tenant settings", icon: Settings },
];
if (import.meta.env.DEV) {
  navigation.push({ key: "pos-test", label: "POS Test Console — Development Only", icon: Terminal });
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
  if (new URLSearchParams(window.location.search).get("member") === "1") return <MemberPage />;
  return <StaffApp />;
}

function StaffApp() {
  const staffMode = new URLSearchParams(window.location.search).get("staff") === "1";
  const [dark, setDark] = useState(() => localStorage.getItem("tenvo-admin-appearance") !== "light");
  const [tenantName, setTenantName] = useState("Workspace");
  useEffect(() => { document.documentElement.classList.toggle("dark", dark); localStorage.setItem("tenvo-admin-appearance", dark ? "dark" : "light"); }, [dark]);
  const [session, setSession] = useState<Session | null>();
  const [platform, setPlatform] = useState(() => { const p = new URLSearchParams(window.location.search).get("panel"); return p !== "socials" && p !== "square"; });
  const [active, setActive] = useState<NavKey>(() => { const p = new URLSearchParams(window.location.search).get("panel"); return p === "clubtiers" ? "clubtiers" : p === "socials" ? "socials" : p === "square" ? "square" : "overview"; });
  useEffect(() => {
    const onPop = () => {
      const saved = window.history.state?.tenvoPanel;
      if (new URLSearchParams(window.location.search).get("panel") === "square") {
        setActive("square"); setPlatform(false);
      } else if (navigation.some(item => item.key === saved)) {
        setActive(saved as NavKey); setPlatform(false);
      } else setActive(cur => cur === "square" ? "overview" : cur);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = (key: NavKey) => {
    const q = new URLSearchParams(window.location.search);
    const isSq = q.get("panel") === "square";
    // Preserve both sides of a Square navigation so Forward restores the actual page.
    window.history.replaceState({ ...window.history.state, tenvoPanel: active }, "");
    if ((key === "square" && !isSq) || (key !== "square" && isSq)) {
      if (key === "square") q.set("panel", "square"); else q.delete("panel");
      const qs = q.toString();
      window.history.pushState({ tenvoPanel: key }, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    } else window.history.replaceState({ ...window.history.state, tenvoPanel: key }, "");
    setActive(key);
  };
  useEffect(() => { api<Session>("/api/staff/me").then(setSession).catch(() => setSession(null)); }, []);
  useEffect(() => {
    setTenantName("Workspace");
    let current = true;
    if (session?.tenantId) api<{tenant:{name:string}}>("/api/admin/overview").then(d=>{if(current)setTenantName(d.tenant.name)}).catch(()=>{});
    return ()=>{current=false};
  }, [session?.tenantId]);
  useEffect(()=>{if(session?.staff.role === "staff")setActive(session.tenantSlug==="cold-beer-tracker"?"coldbeer":session.operatingMode==="club"?"checkin":session.tenantSlug === "hammer-burger" ? "points" : "redeem")},[session?.staff.role, session?.tenantSlug, session?.operatingMode]);
  const activeLabel = useMemo(() => navigation.find((item) => item.key === active)!.label, [active]);
  if (session === undefined) return <main className="loading">Loading Tenvo…</main>;
  if (!session) return <AuthView onLogin={setSession} />;

  const showPlatform = session.staff.role === "platform_admin" && ((platform && !staffMode) || !session.tenantId);
  const club = session.operatingMode === "club";
  const isStaff = session.staff.role === "staff";
  const clubHidden = ["integrations","redeem","points","pos-test","plans"];
  const loyaltyHidden = ["checkin","clubtiers","attendance"];
  const isHammerPilot = session.tenantSlug === "hammer-burger";
  const isCbt = session.tenantSlug === "cold-beer-tracker";
  const refetchSession = async () => setSession(await api<Session>("/api/staff/me"));
  if(staffMode && session.tenantId && !showPlatform) return <StaffPwa key={session.tenantId} session={session} name={tenantName} onLogout={async()=>{await api("/api/staff/logout",{method:"POST"});setSession(null);setPlatform(true)}}/>;
  const canSquare = session.staff.role === "owner" || session.staff.role === "platform_admin";
  const content =
    showPlatform ? <PlatformPanel onSelect={async()=>{setSession(await api<Session>("/api/staff/me"));setPlatform(false);setActive("overview")}}/> :
    active === "square" && canSquare && session.tenantId ? <SquarePanel key={`${session.tenantId}-square`} /> :
    active === "coldbeer" && isCbt ? <ColdBeerPanel key={session.tenantId} session={session} /> :
    club && active === "checkin" ? <AttendancePanel /> :
    club && active === "clubtiers" && !isStaff ? <ClubTiersPanel role={session.staff.role} /> :
    club && active === "attendance" && !isStaff ? <AttendanceReport /> :
    club && isStaff ? <AttendancePanel /> :
    club && clubHidden.includes(active) ? <OverviewPanel onMembers={()=>setActive("members")} onBrand={()=>setActive("brand")} /> :
    active === "points" && isHammerPilot ? <PointsPanel session={session} /> :
    (active === "redeem" || (session.staff.role === "staff" && !isHammerPilot)) ? <RedemptionPanel/> :
    active === "integrations" ? <Shift4Panel /> :
    active === "catalog" ? <DataPanel endpoint="/api/admin/catalog" noun="Catalog" /> :
    active === "push" ? <PushPanel tenantId={session.tenantId} /> : active === "events" ? <EventsPanel tenantId={session.tenantId} /> :
    active === "reports" ? <ReportsPanel /> :
    active === "members" ? <MembersPanel role={session.staff.role} club={club} /> :
    active === "pos-test" && import.meta.env.DEV ? <PosTestConsole /> :
    active === "plans" ? <PlansPanel /> :
    active === "locations" ? <LocationsPanel /> :
    active === "staff" ? <StaffPanel /> :
    active === "brand" ? <BrandPanel /> :
     active === "socials" ? <SocialsPanel role={session.staff.role} /> :
    active === "settings" ? <SettingsPanel role={session.staff.role} onModeChange={refetchSession} /> :
    <OverviewPanel onMembers={()=>setActive("members")} onBrand={()=>setActive("brand")} />;

  return (
    <div className="admin-app">
      <div className="app-topbar"><a className="staff-launch-button" href="/admin/?staff=1">Staff check-in app</a><a className="wordmark" href="/admin/">tenvo<sup>®</sup></a><span className="workspace-pill"><Monitor size={18}/>{showPlatform ? "Super admin" : isCbt && isStaff ? "Staff dashboard" : "Owner dashboard"}</span><span className="connection-label"><i/>Hosted workspace</span></div>
      <div className="shell">
      <aside className="workspace-sidebar">
        <div className="workspace-identity"><div className="workspace-avatar">{showPlatform ? "T" : tenantName.slice(0,2).toUpperCase()}</div><div><strong>{showPlatform?"Tenvo platform":tenantName}</strong><small>{showPlatform?"All client workspaces":"Client workspace"}</small></div></div>
        <p className="nav-caption">WORKSPACE</p>
         <nav aria-label="Workspace">{session.staff.role === "platform_admin" && <button className={showPlatform?"active":""} onClick={()=>setPlatform(true)} data-testid="nav-all-clients"><ShieldCheck size={20}/><span>All clients</span></button>}{navigation.filter(item=>item.key==="square" ? canSquare : item.key==="coldbeer" ? isCbt : (club ? !clubHidden.includes(item.key) && (!isStaff || item.key==="checkin") : !loyaltyHidden.includes(item.key)) && (item.key!=="points" || isHammerPilot) && (club || session.staff.role!=="staff" || item.key==="redeem" || (item.key==="points" && isHammerPilot)) && ((item.key !== "events" && item.key !== "push") || session.staff.role === "owner" || session.staff.role === "platform_admin") && (item.key !== "socials" || session.staff.role === "owner" || session.staff.role === "platform_admin")).map(({ key, label, icon: Icon }) => <button key={key} disabled={!session.tenantId && key !== "events"} title={!session.tenantId && key === "events" ? "Select a tenant workspace to manage events" : undefined} className={!showPlatform && active === key ? "active" : ""} onClick={() => {go(key);setPlatform(false)}} data-testid={`nav-${key}`}><Icon size={20} /><span>{label}</span></button>)}</nav>
        <div className="sidebar-footer"><strong>{session.staff.name}</strong><small>{session.staff.role.replaceAll("_"," ")}</small><button onClick={async()=>{await api("/api/staff/logout",{method:"POST"});setSession(null);setPlatform(true)}}><LogOut size={16}/>Sign out</button></div>
      </aside>
      <div className="workspace-main">
        <div className="workspace-toolbar"><span>Workspace <ChevronRight size={16}/> <b>{showPlatform?"All clients":activeLabel}</b></span><button onClick={()=>setDark(!dark)}>{dark?<Sun size={18}/>:<Moon size={18}/>} {dark?"Light mode":"Dark mode"}</button></div>
        <main>
          <header><div><p className="eyebrow">{showPlatform?"TENVO PLATFORM":tenantName.toUpperCase()}</p><h1>{showPlatform?"Your client community.":active==="overview"?"Welcome back.":activeLabel}</h1><p className="muted page-description">{showPlatform?"Manage every brand from one place.":active==="overview"?"Here’s how your membership community is doing.":"Manage your workspace."}</p></div></header>
          <div key={session.tenantId || "platform"}>{content}</div>
          <footer className="workspace-footer"><span><i/>Connected to hosted backend</span><span>{showPlatform?"Platform access":"Tenant-scoped workspace"}</span></footer>
          <PolicyLinks />
        </main>
      </div>
      </div>
    </div>
  );
}
