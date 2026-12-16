import { PolicyLinks } from "./PolicyLinks";
import {StaffPwa} from "./StaffPwa";
import { ColdBeerPanel } from "./ColdBeerPanel";
import { RewardsTestPanel } from "./RewardsTestPanel";
import { useEffect, useMemo, useState } from "react";
import { PackageOpen } from "lucide-react";
import { buildNav, buildPlaces, isNavKey, navContext, navItem, placeOfPage, staffPage, type NavKey } from "./navigation";
import { Shell } from "./ui2/Shell";
import { ColdBeerToday } from "./ui2/ColdBeerToday";
import { PointOfSalePage } from "./ui2/PointOfSalePage";
import { EventsPage, UpdatesPage } from "./ui2/ContentPages";
import { MembersPage } from "./ui2/MembersPage";
import { AppContentPage } from "./ui2/AppContentPage";
import { SocialsPage } from "./ui2/SocialsPage";
import { ShopPage } from "./ui2/ShopPage";
import { InsightsPage } from "./ui2/InsightsPage";
import { PaymentsPage } from "./ui2/PaymentsPage";
import { PosTestConsole } from "./PosTestConsole";
import { MembershipsPage, MembersWithPoints, PointsPage, PosPage, RedeemPage } from "./ui2/LoyaltyPages";
import { RewardsSetupPage } from "./ui2/RewardsSetupPage";
import { CheckInPage, AttendancePage } from "./ui2/ClubPages";
import { CatalogPage, ReportsPage } from "./ui2/ReportsCatalogPages";
import { BusinessSettingsPage, LocationsPage, StaffPage } from "./ui2/SettingsPages";

import { TodayPage } from "./ui2/TodayPage";
import {PlatformPanel} from "./PlatformPanel";

import { SquarePanel } from "./SquarePanel";

import { ClubTiersPage } from "./ui2/ClubTiersPage";
import { MemberPage } from "./MemberPage";
import { AuthView } from "./AuthView";
import { api, type Session } from "./api";
import { DesignPreview } from "./ui2/DesignPreview";

// Panels addressable by ?panel= with real history entries.
const DEEP_PANELS: NavKey[] = ["square", "pos", "payments", "rewards-test", "design", "insights", "shop"];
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
  useEffect(() => { document.documentElement.classList.toggle("dark", dark); localStorage.setItem("tenvo-admin-appearance", dark ? "dark" : "light"); if (!staffMode) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0e1120" : "#ffffff"); }, [dark, staffMode]);
  const [session, setSession] = useState<Session | null>();
  const [platformClient, setPlatformClient] = useState<string | null>(null);
  const [platform, setPlatform] = useState(() => { const p = new URLSearchParams(window.location.search).get("panel"); return p !== "socials" && p !== "shop" && p !== "square" && p !== "pos" && p !== "payments" && p !== "rewards-test" && p !== "design" && p !== "insights"; });
  const [active, setActive] = useState<NavKey>(() => { const p = new URLSearchParams(window.location.search).get("panel"); return p === "clubtiers" ? "clubtiers" : p === "socials" ? "socials" : p === "shop" ? "shop" : p === "square" ? "square" : p === "pos" ? "pos" : p === "payments" ? "payments" : p === "rewards-test" ? "rewards-test" : p === "design" ? "design" : p === "insights" ? "insights" : "overview"; });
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
    const ctx=navContext(session, import.meta.env.DEV);
    const visible=buildNav(ctx);
    if(!visible.length||visible.some(item=>item.key===active))return;
    // Open on the first place (Today, or the business's own module such as Bars).
    setActive(buildPlaces(visible, ctx)[0]?.pages[0]?.key ?? visible[0].key);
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
  // Insights covers every business when no client workspace is selected.
  const insightsActive = active === "insights" && !platform;
  const showPlatform = isPlatformAdmin && !rewardsTestActive && !designActive && !insightsActive && ((platform && !staffMode) || !session.tenantId);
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
  // Without a selected client workspace only Tenvo's own tools work.
  const places = buildPlaces(visibleNav, navCtx).filter((pl) => session.tenantId || pl.key === "tenvo");
  const content =
    showPlatform ? <PlatformPanel openClientId={platformClient} onOpenClient={setPlatformClient} onSelect={async(page)=>{setSession(await api<Session>("/api/staff/me"));setPlatform(false);setActive(page??"overview")}}/> :
    active === "insights" ? (isPlatformAdmin ? <InsightsPage key={session.tenantId ?? "all"} tenantId={session.tenantId} /> : <section className="card" role="alert"><h2>Platform administrator access required</h2></section>) :
    active === "design" ? (isPlatformAdmin ? <DesignPreview /> : <section className="card" role="alert"><h2>Platform administrator access required</h2></section>) :
    active === "rewards-test" ? (isPlatformAdmin ? <RewardsTestPanel key={`${session.staff.id}-rewards-test`} /> : <section className="card" role="alert" data-testid="rewards-test-restricted"><p className="eyebrow">SYNTHETIC / SQUARE SANDBOX</p><h2>Platform administrator access required</h2><p>The synthetic rewards tester is limited to Tenvo platform administrators. Your account has no access to this beta test workspace, and live rewards are not affected.</p></section>) :
    active === "payments" && !canPayments ? <section className="card" role="alert"><h2>Owner access required</h2><p>Membership payments are available only to the workspace owner or a platform administrator with a selected workspace. Your account cannot view this payment history.</p></section> :
    active === "payments" && canPayments ? <PaymentsPage key={`${session.staff.id}-${session.tenantId}-payments`} scopeKey={`${session.staff.id}:${session.tenantId}`} /> :
    active === "square" && canSquare && session.tenantId ? <SquarePanel key={`${session.tenantId}-square`} /> :
    active === "coldbeer" && isCbt ? <ColdBeerPanel key={session.tenantId} session={session} /> :
    // A Cold Beer business's Today is about its bars, not memberships.
    active === "overview" && isCbt && !isStaff ? <ColdBeerToday onBars={() => go("coldbeer")} onOpenBar={(id) => { const q = new URLSearchParams(window.location.search); q.set("bar", id); window.history.replaceState(window.history.state, "", `${window.location.pathname}?${q}`); go("coldbeer"); }} /> :
    club && active === "checkin" ? <CheckInPage /> :
    club && active === "clubtiers" && !isStaff ? <ClubTiersPage role={session.staff.role} /> :
    club && active === "attendance" && !isStaff ? <AttendancePage /> :
    club && isStaff ? <CheckInPage /> :
    club && clubHidden.includes(active) ? <TodayPage onMembers={()=>go("members")} /> :
    active === "points" && hasPoints ? <PointsPage session={session} /> :
    active === "rewards" && hasPoints ? <RewardsSetupPage /> :
    (active === "redeem" || (session.staff.role === "staff" && !hasPoints)) ? <RedeemPage /> :
    active === "integrations" ? <PosPage /> :
    active === "pos" && hasPoints ? <PointOfSalePage /> :
    active === "catalog" ? <CatalogPage /> :
    active === "push" ? <UpdatesPage role={session.staff.role} /> : active === "events" ? <EventsPage /> :
    active === "reports" ? <ReportsPage /> :
    // Points businesses keep the older page for now: it has their Purchase Points tab.
    active === "members" ? (hasPoints && !club ? <MembersWithPoints session={session} role={session.staff.role} benefits={!isCbt} /> : <MembersPage role={session.staff.role} club={club} benefits={!isCbt} marketing={isCbt} />) :
    active === "pos-test" && import.meta.env.DEV ? <PosTestConsole /> :
    active === "plans" ? <MembershipsPage /> :
    active === "locations" ? <LocationsPage /> :
    active === "staff" ? <StaffPage role={session.staff.role} meId={session.staff.id} /> :
    active === "brand" ? <AppContentPage businessName={session.tenantName ?? tenantName} /> :
     active === "socials" ? <SocialsPage role={session.staff.role} /> :
    active === "shop" ? <ShopPage /> :
    active === "settings" ? <BusinessSettingsPage role={session.staff.role} onSaved={refetchSession} /> :
    <TodayPage onMembers={()=>go("members")} points={hasPoints && !club && !isStaff} />;

  const signOut = async () => { await api("/api/staff/logout", { method: "POST" }); setSession(null); setPlatform(true); };
  const place = placeOfPage(places, active);
  const title = showPlatform ? "All clients" : rewardsTestActive ? "Rewards test" : active === "overview" ? "Today" : place && place.pages.length > 1 ? place.label : place?.label ?? activeLabel;
  const description = showPlatform ? "Every business on Tenvo, in one place." : rewardsTestActive ? "Beta test only. Synthetic Square Sandbox workspace, isolated from real restaurant service. Live rewards are not enabled." : active === "payments" && canPayments ? "Read-only membership invoices from Stripe for this workspace." : undefined;
  const roleLabel = viewingAsOwner ? "Tenvo admin, viewing as owner" : session.staff.role === "platform_admin" ? "Tenvo admin" : session.staff.role[0].toUpperCase() + session.staff.role.slice(1);

  return (
    <Shell
      places={places}
      active={showPlatform ? null : active}
      onGo={(key) => { go(key); setPlatform(false); }}
      businessName={session.tenantName ?? tenantName}
      staffName={session.staff.name}
      roleLabel={roleLabel}
      dark={dark}
      onToggleDark={() => setDark(!dark)}
      onSignOut={() => { signOut().catch(() => undefined); }}
      staffAppHref={session.tenantId ? "/admin/?staff=1" : undefined}
      allClients={isPlatformAdmin ? { active: showPlatform, onOpen: () => { setPlatform(true); setPlatformClient(null); } } : undefined}
      banner={viewingAsOwner ? <div className="view-as-banner" role="status" data-testid="view-as-banner"><span>You are viewing {session.tenantName ?? tenantName} as its owner. You can make changes for them.</span><button type="button" onClick={() => exitOwnerView().catch(() => undefined)} data-testid="button-exit-owner-view">Exit owner view</button></div> : undefined}
      title={title}
      description={description}
    >
      <div key={session.tenantId || "platform"}>{content}</div>
      <PolicyLinks />
    </Shell>
  );
}
