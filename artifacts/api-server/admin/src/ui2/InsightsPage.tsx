/* v2 Insights (Tenvo only for now): one business's members, app usage, sign-up funnel and club
   activity, plus API health and every business side by side. Every number shows its change from
   the previous period. Later this opens to owners per business as a paid module. */
import { useEffect, useState } from "react";
import { Activity, RefreshCw } from "lucide-react";
import { api } from "../api";
import { Badge, Button, Card, DataTable, EmptyState, LoadingRows, Message, Segmented, StatTile, errorText, type Column } from "./index";
import "./bars.css";
import "./content.css";
import "./insights.css";

type Range = "7" | "30" | "90";
type Business = { id: string; name: string; slug: string; members: number; newMembers: number; mau: number; appUsers: number; lastEvent: string | null };
type Health = { tracking: boolean; requests: number; errorRate: number | null; slowRate: number | null; avgMs: number | null; dailyRequests: number[]; dailyErrorRate: number[]; areas: Array<{ area: string; requests: number; errorRate: number | null; avgMs: number | null }> };
type Platform = { days: number; businesses: Business[]; health: Health; sentry: boolean };
type Detail = {
  days: number;
  members: { total: number; new: number; newBefore: number; daily: number[] };
  signedIn: { mau: number; wau: number; share: number | null };
  usage: {
    tracking: boolean; firstEvent: string | null; users: number; usersBefore: number; sessions: number; sessionsBefore: number;
    screenViews: number; screenViewsBefore: number; dau: number; dailyUsers: number[]; dailySessions: number[];
    screens: Array<{ screen: string; views: number; users: number }>; actions: Array<{ name: string; count: number; users: number }>;
    funnel: Array<{ step: string; devices: number }>; retention: { cohort: number; returned: number; rate: number | null };
    versions: Array<{ version: string; devices: number }>;
  };
  club: { rsvps: number; checkIns: number; upcomingEvents: number; activeMemberships: number; newMemberships: number };
};

const n = (v: number) => v.toLocaleString("en-US");
const words = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const STEP: Record<string, string> = {
  app_open: "Opened the app", signup_started: "Started sign-up", signup_code_sent: "Code sent",
  signup_code_entered: "Code entered", signup_completed: "Joined",
};

/** "+12 vs previous 30 days", colored by direction. */
function change(now: number, before: number, days: number): { note: string; direction?: "up" | "down" } {
  const d = now - before;
  if (d === 0) return { note: `Same as previous ${days} days` };
  return { note: `${d > 0 ? "+" : "−"}${n(Math.abs(d))} vs previous ${days} days`, direction: d > 0 ? "up" : "down" };
}

export function InsightsPage({ tenantId }: { tenantId: string | null }) {
  const [days, setDays] = useState<Range>("30");
  const [platform, setPlatform] = useState<Platform>();
  const [selected, setSelected] = useState<string | null>(tenantId);
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true); setError("");
    try {
      const p = await api<Platform>(`/api/platform/insights?days=${days}`);
      setPlatform(p);
      const id = selected ?? p.businesses[0]?.id ?? null;
      if (id && id !== selected) setSelected(id);
      setDetail(id ? await api<Detail>(`/api/platform/insights/${id}?days=${days}`) : undefined);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, [days, selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const business = platform?.businesses.find((b) => b.id === selected);
  const d = Number(days);

  return <div className="tv-ins">
    <div className="tv-ins__head">
      <div className="tv-ins__title">
        <span className="tv-label">{business?.name ?? "Insights"}</span>
        <span className="tv-meta tv-faint">Only Tenvo admins see this page.</span>
      </div>
      <div className="tv-ins__actions">
        <Segmented label="Time range" value={days} onChange={setDays} options={[{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }]} />
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void load()} icon={<RefreshCw size={16} aria-hidden />}>Refresh</Button>
      </div>
    </div>
    {error && <Message>{error}</Message>}
    {!platform && !error && <LoadingRows label="Loading insights" />}
    {detail && <BusinessView detail={detail} days={d} />}
    {platform && <>
      <HealthCard health={platform.health} sentry={platform.sentry} days={d} />
      <Card title="All businesses">
        <DataTable<Business>
          rows={platform.businesses}
          rowKey={(b) => b.id}
          onRowClick={(b) => { setSelected(b.id); window.scrollTo({ top: 0, behavior: "smooth" }); }}
          columns={businessColumns(d, selected)}
        />
      </Card>
    </>}
  </div>;
}

function businessColumns(days: number, selected: string | null): Array<Column<Business>> {
  return [
    { key: "name", label: "Business", primary: true, render: (b) => <span className="tv-ins__bizname">{b.name}{b.id === selected && <Badge tone="info">Showing</Badge>}</span> },
    { key: "members", label: "Members", numeric: true, render: (b) => n(b.members) },
    { key: "new", label: `New, ${days} days`, numeric: true, render: (b) => n(b.newMembers) },
    { key: "mau", label: "Signed in, 30 days", numeric: true, render: (b) => n(b.mau) },
    { key: "users", label: `App users, ${days} days`, numeric: true, render: (b) => (b.lastEvent ? n(b.appUsers) : <span className="tv-faint">Not tracking</span>) },
  ];
}

function BusinessView({ detail, days }: { detail: Detail; days: number }) {
  const { members, signedIn, usage, club } = detail;
  const perUser = usage.users ? (usage.sessions / usage.users).toFixed(1) : "0";
  return <>
    <div className="tv-today__stats">
      <StatTile label="Members" value={n(members.total)} trend={members.daily} direction={change(members.new, members.newBefore, days).direction} note={`${n(members.new)} new · ${change(members.new, members.newBefore, days).note}`} />
      <StatTile label="Signed in, last 30 days" value={n(signedIn.mau)} note={signedIn.share != null ? `${signedIn.share}% of members · ${n(signedIn.wau)} this week` : "No members yet"} />
      <StatTile label="App users" value={usage.tracking ? n(usage.users) : "—"} trend={usage.tracking ? usage.dailyUsers : undefined} {...(usage.tracking ? change(usage.users, usage.usersBefore, days) : { note: "Starts with the next app update" })} />
      <StatTile label="Sessions" value={usage.tracking ? n(usage.sessions) : "—"} trend={usage.tracking ? usage.dailySessions : undefined} note={usage.tracking ? `${perUser} per user · ${n(usage.dau)} users today` : "Starts with the next app update"} />
    </div>

    {!usage.tracking && <Message tone="ok">App usage shows up here once this business's app sends events. Members, sign-ins and club numbers above already come from Tenvo.</Message>}

    <div className="tv-today__grid">
      <Card title="Daily app users">
        {usage.tracking
          ? <Bars values={usage.dailyUsers} days={days} label={`Daily app users for the last ${days} days`} unit="users" />
          : <EmptyState icon={<Activity size={24} aria-hidden />} title="No app events yet" body="Daily users, screens and the sign-up funnel fill in once the app tracker ships." />}
      </Card>
      <Card title="Sign-up funnel">
        <Funnel steps={usage.funnel} />
      </Card>
    </div>

    <div className="tv-today__grid">
      <Card title="Top screens">
        <RankList rows={usage.screens.map((s) => ({ label: s.screen, value: s.views, meta: `${n(s.users)} users` }))} empty="Screens people open show up here." />
      </Card>
      <Card title="Top actions">
        <RankList rows={usage.actions.map((a) => ({ label: words(a.name), value: a.count, meta: `${n(a.users)} users` }))} empty="Taps like directions, favorites and RSVPs show up here." />
      </Card>
    </div>

    <div className="tv-today__grid">
      <Card title="Club and events">
        <ul className="tv-rows">
          <Row label="RSVPs" value={n(club.rsvps)} meta={`Last ${days} days`} />
          <Row label="Check-ins" value={n(club.checkIns)} meta={`Last ${days} days`} />
          <Row label="Upcoming events" value={n(club.upcomingEvents)} />
          <Row label="Active memberships" value={n(club.activeMemberships)} meta={`${n(club.newMemberships)} new in ${days} days`} />
        </ul>
      </Card>
      <Card title="Coming back">
        <ul className="tv-rows">
          <Row label="Came back within a week" value={usage.retention.rate != null ? `${usage.retention.rate}%` : "—"} meta={usage.retention.cohort ? `${n(usage.retention.returned)} of ${n(usage.retention.cohort)} new users from last week` : "Needs two weeks of app events"} />
          {usage.versions.map((v) => <Row key={v.version} label={`App ${v.version}`} value={n(v.devices)} meta="devices, last 7 days" />)}
          {!usage.versions.length && <Row label="App versions" value="—" meta="Shows which build people are on" />}
        </ul>
      </Card>
    </div>
  </>;
}

function HealthCard({ health, sentry, days }: { health: Health; sentry: boolean; days: number }) {
  return <Card title="API health, all businesses" action={sentry ? <Badge tone="success">Crash reports on</Badge> : <Badge>Crash reports off</Badge>}>
    {health.tracking
      ? <div className="tv-ins__health">
          <div className="tv-ins__kv"><span className="tv-meta tv-faint">Requests</span><span className="tv-num-m">{n(health.requests)}</span></div>
          <div className="tv-ins__kv"><span className="tv-meta tv-faint">Server errors</span><span className="tv-num-m">{health.errorRate ?? 0}%</span></div>
          <div className="tv-ins__kv"><span className="tv-meta tv-faint">Average response</span><span className="tv-num-m">{health.avgMs ?? 0} ms</span></div>
          <div className="tv-ins__kv"><span className="tv-meta tv-faint">Slower than 1 s</span><span className="tv-num-m">{health.slowRate ?? 0}%</span></div>
          {health.areas.map((a) => <div key={a.area} className="tv-ins__kv"><span className="tv-meta tv-faint">{a.area === "app" ? "Member apps" : "Dashboard"}</span><span className="tv-body-sm">{n(a.requests)} · {a.errorRate ?? 0}% errors · {a.avgMs ?? 0} ms</span></div>)}
        </div>
      : <EmptyState title="Collecting" body={`Request counts start with this release. Check back in a few minutes; this card covers the last ${days} days.`} />}
    {!sentry && <p className="tv-meta tv-faint tv-ins__foot">Add a SENTRY_DSN secret in Replit to send server errors to Sentry.</p>}
  </Card>;
}

function Bars({ values, days, label, unit }: { values: number[]; days: number; label: string; unit: string }) {
  const max = Math.max(1, ...values);
  const start = new Date(Date.now() - (days - 1) * 864e5);
  const fmt = (dt: Date) => dt.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return <div className="tv-ins__chart" role="img" aria-label={label}>
    {values.map((v, i) => <div key={i} className="tv-ins__bar" title={`${fmt(new Date(start.getTime() + i * 864e5))}: ${n(v)} ${unit}`}>
      <span style={{ height: `${Math.max(v > 0 ? 3 : 0, (v / max) * 100)}%` }} />
    </div>)}
    <div className="tv-ins__axis tv-meta tv-faint"><span>{fmt(start)}</span><span>Today</span></div>
  </div>;
}

function Funnel({ steps }: { steps: Detail["usage"]["funnel"] }) {
  const top = Math.max(1, steps[0]?.devices ?? 0);
  if (!steps.some((s) => s.devices > 0)) return <EmptyState title="No sign-ups tracked yet" body="Each step from opening the app to joining shows here, with where people stop." />;
  return <ol className="tv-ins__funnel">
    {steps.map((s, i) => {
      const prev = i > 0 ? steps[i - 1].devices : null;
      const kept = prev ? Math.round((s.devices / prev) * 100) : null;
      return <li key={s.step}>
        <div className="tv-ins__funnel-row"><span className="tv-body-sm">{STEP[s.step] ?? words(s.step)}</span><span className="tv-body-sm"><strong>{n(s.devices)}</strong>{kept != null && <span className="tv-faint"> · {kept}% of previous</span>}</span></div>
        <div className="tv-ins__meter"><span style={{ width: `${(s.devices / top) * 100}%` }} /></div>
      </li>;
    })}
  </ol>;
}

function RankList({ rows, empty }: { rows: Array<{ label: string; value: number; meta: string }>; empty: string }) {
  if (!rows.length) return <EmptyState title="Nothing yet" body={empty} />;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return <ul className="tv-rows">{rows.map((r) => <li key={r.label} className="tv-rowstatic tv-ins__rank">
    <span className="tv-rowbtn__main"><span className="tv-label">{r.label}</span><span className="tv-ins__meter tv-ins__meter--thin"><span style={{ width: `${(r.value / max) * 100}%` }} /></span></span>
    <span className="tv-ins__rank-end"><span className="tv-body-sm">{n(r.value)}</span><span className="tv-meta tv-faint">{r.meta}</span></span>
  </li>)}</ul>;
}

function Row({ label, value, meta }: { label: string; value: string; meta?: string }) {
  return <li className="tv-rowstatic">
    <span className="tv-rowbtn__main"><span className="tv-label">{label}</span>{meta && <span className="tv-meta tv-faint">{meta}</span>}</span>
    <span className="tv-num-m">{value}</span>
  </li>;
}
