import { PushPanel } from "./PushPanel";
import { PolicyLinks } from "./PolicyLinks";
import {StaffPwa} from "./StaffPwa";
import { ColdBeerPanel } from "./ColdBeerPanel";
import { RewardsTestPanel } from "./RewardsTestPanel";
import { useEffect, useMemo, useState } from "react";
import { PackageOpen, ShieldCheck, Sun, Moon, ChevronRight, Monitor, LogOut } from "lucide-react";
import { ALL_NAV, buildNav, groupNav, isNavKey, navContext, navItem, staffPage, type NavKey } from "./navigation";
import { PaymentsPanel } from "./PaymentsPanel";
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
import { DesignPreview } from "./ui2/DesignPreview";
import { EventsPanel } from "./EventsPanel";
import { SocialsPanel } from "./SocialsPanel";

// Panels addressable by ?panel= with real history entries.
const DEEP_PANELS: NavKey[] = ["square", "payments", "rewards-test", "design"];
const deepPanel = () => { const p = new URLSearchParams(window.location.search).get("panel") as NavKey | null; return p && DEEP_PANELS.includes(p) ? p : null; };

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
  const [platformClient, setPlatformClient] = useState<string | null>(null);
  const [platform, setPlatform] = useState(() => { const p = new URLSearchParams(window.location.search).get("panel"); return p !== "socials" && p !== "square" && p !== "payments" && p !== "rewards-test" && p !== "design"; });
  const [active, setActive] = useState<NavKey>(() => { const p = new URLSearchParams(window.location.search).get("panel"); return p === "clubtiers" ? "clubtiers" : p === "socials" ? "socials" : p === "square" ? "square" : p === "payments" ? "payments" : p === "rewards-test" ? "rewards-test" : p === "design" ? "design" : "overview"; });
  useEffect(() => {
    const onPop = () => {
      const saved = window.history.state?.tenvoPanel;
      const deep = deepPanel();
      if (deep) {
        setActive(deep); setPlatform(false);
      } else if (isNavKey(saved)) {
        setActive(saved as NavKey); setPlatform(false);
      } else setActive(cur => DEEP_PANELS.includes(cur) ? "overview" : cur);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = (key: NavKey) => {
    const q = new URLSearchParams(window.location.search);
    const current = deepPanel();
    const target = DEEP_PANELS.includes(key) ? key : null;
    // Preserve both sides of a deep-linked navigation so Forward restores the actual page.
    window.history.replaceState({ ...window.history.state, tenvoPanel: active }, "");
    if (target !== current) {
      if (target) q.set("panel", target); else q.delete("panel");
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
  useEffect(()=>{if(session?.staff.role === "staff")setActive(staffPage(navContext(session)))},[session]);
  // A business whose menu hides the current page opens on its first page instead.
  useEffect(()=>{
    if(!session?.tenantId||session.staff.role==="platform_admin")return;
    const visible=buildNav(navContext(session, import.meta.env.DEV));
    if(!visible.length||visible.some(item=>item.key===active))return;
    setActive(visible[0].key);
  },[session, active]);
  const activeLabel = useMemo(() => navItem(active).label, [active]);
  if (session === undefined) return <main className="loading">Loading Tenvo…</main>;
  if (!session) return <AuthView onLogin={setSession} />;

  const isPlatformAdmin = session.staff.role === "platform_admin";
  // Authorized synthetic rewards tester takes precedence over the forced platform view (works with no selected tenant).
  // Platform-only panels that work without a selected client workspace.
  const rewardsTestActive = active === "rewards-test" && !platform;
  // The design preview also works without a selected client workspace.
  const designActive = active === "design" && !platform;
  const showPlatform = isPlatformAdmin && !rewardsTestActive && !designActive && ((platform && !staffMode) || !session.tenantId);
  const club = session.operatingMode === "club";
  const isStaff = session.staff.role === "staff";
  const clubHidden = ["integrations","redeem","points","pos-test","plans"];
  // Points pages show for any business with the Loyalty points module switched on.
  const hasPoints = !!session.modules?.includes("points");
  // Shown when the business has Cold Beer Tracker switched on, whatever its name.
  const isCbt = !!session.coldBeer?.length;
  const refetchSession = async () => setSession(await api<Session>("/api/staff/me"));
  const viewingAsOwner = session.viewingAs === "owner";
  // Back to this client's page on the platform, with the administrator's own access.
  const exitOwnerView = async () => {
    await api("/api/staff/view-as/exit", { method: "POST" });
    setPlatformClient(session.tenantId);
    await refetchSession();
    setPlatform(true);
  };
  if(staffMode && session.tenantId && !showPlatform) return <StaffPwa key={session.tenantId} session={session} name={tenantName} onLogout={async()=>{await api("/api/staff/logout",{method:"POST"});setSession(null);setPlatform(true)}}/>;
  const canSquare = session.staff.role === "owner" || session.staff.role === "platform_admin";
  const canPayments = (session.staff.role === "owner" || session.staff.role === "platform_admin") && !!session.tenantId;
  // Core pages plus what this business's modules add (see navigation.ts).
  const navCtx = navContext(session, import.meta.env.DEV);
  const visibleNav = buildNav(navCtx);
  const visibleGroups = groupNav(visibleNav, navCtx);
  const navButton = ({ key, label, icon: Icon }: typeof ALL_NAV[number]) => <button key={key} type="button" disabled={!session.tenantId && key !== "events" && key !== "rewards-test" && key !== "design"} title={!session.tenantId && key === "events" ? "Select a tenant workspace to manage events" : undefined} aria-label={label} aria-current={!showPlatform && active === key ? "page" : undefined} className={!showPlatform && active === key ? "active" : ""} onClick={() => {go(key);setPlatform(false)}} data-testid={`nav-${key}`}><Icon size={18} aria-hidden="true" /><span>{label}</span></button>;
  const content =
    showPlatform ? <PlatformPanel openClientId={platformClient} onOpenClient={setPlatformClient} onSelect={async()=>{setSession(await api<Session>("/api/staff/me"));setPlatform(false);setActive("overview")}}/> :
    active === "design" ? (isPlatformAdmin ? <DesignPreview /> : <section className="card" role="alert"><h2>Platform administrator access required</h2></section>) :
    active === "rewards-test" ? (isPlatformAdmin ? <RewardsTestPanel key={`${session.staff.id}-rewards-test`} /> : <section className="card" role="alert" data-testid="rewards-test-restricted"><p className="eyebrow">SYNTHETIC / SQUARE SANDBOX</p><h2>Platform administrator access required</h2><p>The synthetic rewards tester is limited to Tenvo platform administrators. Your account has no access to this beta test workspace, and live rewards are not affected.</p></section>) :
    active === "payments" && !canPayments ? <section className="card" role="alert"><h2>Owner access required</h2><p>Membership payments are available only to the workspace owner or a platform administrator with a selected workspace. Your account cannot view this payment history.</p></section> :
    active === "payments" && canPayments ? <PaymentsPanel key={`${session.staff.id}-${session.tenantId}-payments`} scopeKey={`${session.staff.id}:${session.tenantId}`} /> :
    active === "square" && canSquare && session.tenantId ? <SquarePanel key={`${session.tenantId}-square`} /> :
    active === "coldbeer" && isCbt ? <ColdBeerPanel key={session.tenantId} session={session} /> :
    club && active === "checkin" ? <AttendancePanel /> :
    club && active === "clubtiers" && !isStaff ? <ClubTiersPanel role={session.staff.role} /> :
    club && active === "attendance" && !isStaff ? <AttendanceReport /> :
    club && isStaff ? <AttendancePanel /> :
    club && clubHidden.includes(active) ? <OverviewPanel onMembers={()=>setActive("members")} onBrand={()=>setActive("brand")} /> :
    active === "points" && hasPoints ? <PointsPanel session={session} /> :
    (active === "redeem" || (session.staff.role === "staff" && !hasPoints)) ? <RedemptionPanel/> :
    active === "integrations" ? <Shift4Panel /> :
    active === "catalog" ? <DataPanel endpoint="/api/admin/catalog" noun="Catalog" /> :
    active === "push" ? <PushPanel tenantId={session.tenantId} /> : active === "events" ? <EventsPanel tenantId={session.tenantId} /> :
    active === "reports" ? <ReportsPanel /> :
    active === "members" ? <MembersPanel role={session.staff.role} club={club} points={hasPoints} /> :
    active === "pos-test" && import.meta.env.DEV ? <PosTestConsole /> :
    active === "plans" ? <PlansPanel /> :
    active === "locations" ? <LocationsPanel /> :
    active === "staff" ? <StaffPanel /> :
    active === "brand" ? <BrandPanel businessName={tenantName} /> :
     active === "socials" ? <SocialsPanel role={session.staff.role} /> :
    active === "settings" ? <SettingsPanel role={session.staff.role} onSaved={refetchSession} /> :
    <OverviewPanel onMembers={()=>setActive("members")} onBrand={()=>setActive("brand")} />;

  return (
    <div className="admin-app"><a className="skip-link" href="#workspace-main">Skip to content</a>
      <div className="app-topbar"><a className="staff-launch-button" href="/admin/?staff=1">Staff check-in app</a><a className="wordmark" href="/admin/">tenvo<sup>®</sup></a><span className="workspace-pill"><Monitor size={18}/>{showPlatform ? "Super admin" : viewingAsOwner ? "Owner view" : rewardsTestActive ? "Sandbox tester" : isCbt && isStaff ? "Staff dashboard" : "Owner dashboard"}</span><span className="connection-label"><i/>Hosted workspace</span></div>
      <div className="shell">
      <aside className="workspace-sidebar">
         <div className="workspace-identity"><div className="workspace-avatar">{showPlatform || rewardsTestActive ? "T" : tenantName.slice(0,2).toUpperCase()}</div><div><strong>{showPlatform?"Tenvo platform":rewardsTestActive?"Synthetic rewards tester":tenantName}</strong><small>{showPlatform?"All client workspaces":rewardsTestActive?"Square Sandbox only":"Client workspace"}</small></div></div>
        <label className="mobile-workspace-nav">Workspace page
          <select value={showPlatform ? "platform" : active} onChange={event => {
            if (event.target.value === "platform") setPlatform(true);
            else { go(event.target.value as NavKey); setPlatform(false); }
          }}>
            {session.staff.role === "platform_admin" && <option value="platform">All clients</option>}
            {visibleGroups.map(group => <optgroup label={group.label} key={group.key}>{group.items.map(item => <option key={item.key} value={item.key} disabled={!session.tenantId && item.key !== "rewards-test"}>{item.label}</option>)}</optgroup>)}
            {!visibleNav.some(item => item.key === active) && !showPlatform && <option value={active} disabled>{activeLabel}</option>}
          </select>
        </label>
                 <nav aria-label="Workspace">{session.staff.role === "platform_admin" && <div className="nav-group"><button type="button" aria-label="All clients" aria-current={showPlatform ? "page" : undefined} className={showPlatform?"active":""} onClick={()=>{setPlatform(true);setPlatformClient(null)}} data-testid="nav-all-clients"><ShieldCheck size={18} aria-hidden="true"/><span>All clients</span></button></div>}{visibleGroups.map(group => { const items = group.items; return items.length ? <div className="nav-group" role="group" aria-labelledby={`nav-group-${group.key}`} key={group.key}><p className="nav-group-label" id={`nav-group-${group.key}`}>{group.label}</p>{items.map(navButton)}</div> : null; })}</nav>
        <div className="sidebar-footer"><strong>{session.staff.name}</strong><small>{viewingAsOwner ? "Tenvo admin, viewing as owner" : session.staff.role.replaceAll("_"," ")}</small><button onClick={async()=>{await api("/api/staff/logout",{method:"POST"});setSession(null);setPlatform(true)}}><LogOut size={16}/>Sign out</button></div>
      </aside>
      <div className="workspace-main">
        <div className="workspace-toolbar"><span>Workspace <ChevronRight size={16}/> <b>{showPlatform?"All clients":activeLabel}</b></span><button type="button" aria-pressed={dark} onClick={()=>setDark(!dark)}>{dark?<Sun size={18}/>:<Moon size={18}/>} {dark?"Light mode":"Dark mode"}</button></div>
        <main id="workspace-main" tabIndex={-1}>
          {viewingAsOwner && <div className="view-as-banner" role="status" data-testid="view-as-banner"><span>You are viewing {session.tenantName ?? tenantName} as its owner. Changes are turned off.</span><button type="button" onClick={() => exitOwnerView().catch(() => undefined)} data-testid="button-exit-owner-view">Exit owner view</button></div>}
          <header><div><p className="eyebrow">{showPlatform?"TENVO PLATFORM":rewardsTestActive?"SYNTHETIC / SQUARE SANDBOX":tenantName.toUpperCase()}</p><h1>{showPlatform?"Your client community.":active==="overview"?"Welcome back.":activeLabel}</h1><p className="muted page-description">{showPlatform?"Manage every brand from one place.":active==="overview"?"Here’s how your membership community is doing.":active==="rewards-test"?"Beta test only. Synthetic Square Sandbox workspace, isolated from real restaurant service. Live rewards are not enabled.":active==="payments"&&canPayments?"Read-only membership invoices from Stripe for this workspace.":"Manage your workspace."}</p></div></header>
          <div key={session.tenantId || "platform"}>{content}</div>
           <footer className="workspace-footer"><span><i/>Connected to hosted backend</span><span>{showPlatform?"Platform access":rewardsTestActive?"Synthetic Square Sandbox only":"Tenant-scoped workspace"}</span></footer>
          <PolicyLinks />
        </main>
      </div>
      </div>
    </div>
  );
}
