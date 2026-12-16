/* v2 Today for membership, club and loyalty businesses (Cold Beer Tracker businesses use ColdBeerToday).
   Same data as before (/api/admin/overview, refreshed every 10 seconds); the marketing card is gone. */
import { useEffect, useState } from "react";
import { Check, Users } from "lucide-react";
import { api } from "../api";
import { Badge, Button, Card, EmptyState, LoadingRows, Message, StatTile, errorText } from "./index";
import { LoyaltyWeek } from "./LoyaltyWeek";
import "./bars.css";
import "./content.css";

type Overview = {
  tenant: { name: string };
  metrics: { members: number; memberships: number; redemptions: number; staff: number };
  members: Array<{ id: string; name: string; email: string; status: string }>;
  activity: Array<{ id: string; name: string; benefit_key: string; quantity: number; redeemed_at: string }>;
};
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((n) => n[0]).join("").slice(0, 2).toUpperCase() || "?";
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return "Just now"; if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} hr ago`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
};
const benefit = (key: string) => key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());

export function TodayPage({ onMembers, points = false }: { onMembers: () => void; points?: boolean }) {
  const [data, setData] = useState<Overview>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true, pending = false;
    async function refresh() {
      if (pending) return; pending = true;
      try { const result = await api<Overview>("/api/admin/overview"); if (alive) { setData(result); setError(""); } }
      catch (e) { if (alive) setError(errorText(e)); }
      finally { pending = false; }
    }
    void refresh();
    const timer = setInterval(refresh, 10000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  if (error && !data) return <Message>{error}</Message>;
  if (!data) return <LoadingRows label="Loading today" />;
  const m = data.metrics;
  return <div className="tv-today">
    {error && <Message>Couldn’t refresh just now. Showing the last numbers. {error}</Message>}
    {points && <LoyaltyWeek />}
    {/* A points business has no memberships or benefits; its numbers are in the weekly view above. */}
    {!points && <div className="tv-today__stats">
      <StatTile label="Members" value={m.members} note="Everyone who has joined" />
      <StatTile label="Active memberships" value={m.memberships} note="Paying or comped right now" />
      <StatTile label="Benefits redeemed" value={m.redemptions} note="This calendar month" />
      <StatTile label="Active staff" value={m.staff} note="People who can sign in" />
    </div>}
    <div className="tv-today__grid">
      <Card title="Newest members" action={<Button size="sm" variant="ghost" onClick={onMembers}>See all</Button>}>
        {data.members.length === 0
          ? <EmptyState icon={<Users size={24} aria-hidden />} title="No members yet" body="People who join show up here first." />
          : <ul className="tv-rows">{data.members.map((p) => <li key={p.id}><button type="button" className="tv-rowbtn" onClick={onMembers}>
              <span className="tv-avatar" aria-hidden>{initials(p.name)}</span>
              <span className="tv-rowbtn__main"><span className="tv-label">{p.name.trim() || "No name yet"}</span><span className="tv-meta tv-faint">{p.email || "No email"}</span></span>
              <span className="tv-rowbtn__end">{p.status === "active" ? <Badge tone="success">Active</Badge> : <Badge>{p.status[0]?.toUpperCase() + p.status.slice(1)}</Badge>}</span>
            </button></li>)}</ul>}
      </Card>
      {!points && <Card title="Recent activity" action={<span className="tv-meta tv-faint">Updates every 10 seconds</span>}>
        {data.activity.length === 0
          ? <EmptyState title="No redemptions yet" body="When staff redeem a benefit, it shows here right away." />
          : <ul className="tv-rows">{data.activity.map((a) => <li key={a.id} className="tv-rowstatic">
              <span className="tv-activity-check" aria-hidden><Check size={16} /></span>
              <span className="tv-rowbtn__main"><span className="tv-label">{a.name}</span><span className="tv-meta tv-faint">Redeemed {a.quantity} × {benefit(a.benefit_key)}</span></span>
              <span className="tv-meta tv-faint">{ago(a.redeemed_at)}</span>
            </li>)}</ul>}
      </Card>}
    </div>
  </div>;
}
