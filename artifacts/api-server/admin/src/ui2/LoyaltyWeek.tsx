/* The owner's week at a glance for a points business: who joined, who came back, what was redeemed.
   Numbers come from /api/admin/loyalty/weekly; weeks start Monday in the business's time zone. */
import { useEffect, useState } from "react";
import { api } from "../api";
import { Card, DataTable, LoadingRows, Message, StatTile, errorText, type Column } from "./index";

type Week = { week: string; joins: number; guestsEarning: number; returningGuests: number; pointsEarned: number; redemptions: number; pointsRedeemed: number; walletCards: number };
type Weekly = { timezone: string; members: number; weeks: Week[]; topRewards: { id: string; name: string; count: number }[] };

const weekOf = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** "4 more than last week", "Same as last week", "2 fewer than last week". */
function compare(now: number, before: number): { note: string; direction?: "up" | "down" } {
  if (now === before) return { note: "Same as last week" };
  const d = now - before;
  return { note: `${Math.abs(d).toLocaleString()} ${d > 0 ? "more" : "fewer"} than last week`, direction: d > 0 ? "up" : "down" };
}

export function LoyaltyWeek() {
  const [data, setData] = useState<Weekly>(), [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    api<Weekly>("/api/admin/loyalty/weekly?weeks=8").then((d) => { if (alive) setData(d); }).catch((e) => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, []);
  if (error) return <Message>Weekly numbers didn’t load. {error}</Message>;
  if (!data) return <LoadingRows label="Loading this week" />;
  const weeks = data.weeks, now = weeks[weeks.length - 1], last = weeks[weeks.length - 2];
  if (!now) return null;
  const tile = (label: string, pick: (w: Week) => number) => {
    const c = last ? compare(pick(now), pick(last)) : { note: "First week" };
    return <StatTile label={label} value={pick(now).toLocaleString()} note={c.note} direction={c.direction} trend={weeks.map(pick)} />;
  };
  const columns: Column<Week>[] = [
    { key: "week", label: "Week of", primary: true, render: (w) => w === now ? `${weekOf(w.week)} (so far)` : weekOf(w.week) },
    { key: "joins", label: "Joined", numeric: true, render: (w) => w.joins.toLocaleString() },
    { key: "back", label: "Came back", numeric: true, render: (w) => w.returningGuests.toLocaleString() },
    { key: "earned", label: "Points", numeric: true, render: (w) => w.pointsEarned.toLocaleString() },
    { key: "redeemed", label: "Redeemed", numeric: true, render: (w) => w.redemptions.toLocaleString() },
    { key: "wallet", label: "Wallet", numeric: true, render: (w) => w.walletCards.toLocaleString() },
  ];
  return <section className="tv-loyalty-week" aria-label="Loyalty this week">
    <div className="tv-loyalty-week__head"><h2>This week so far</h2><span className="tv-meta tv-faint">{data.members.toLocaleString()} members in all · weeks start Monday</span></div>
    <div className="tv-today__stats">
      {tile("New members", (w) => w.joins)}
      {tile("Guests who came back", (w) => w.returningGuests)}
      {tile("Rewards redeemed", (w) => w.redemptions)}
      {tile("Points earned", (w) => w.pointsEarned)}
    </div>
    <div className="tv-today__grid tv-loyalty-week__grid">
      <Card title="Last 8 weeks"><div className="tv-pg-table"><DataTable columns={columns} rows={[...weeks].reverse()} rowKey={(w) => w.week} /></div></Card>
      <Card title="Redeemed this week">
        {data.topRewards.length === 0 ? <p className="tv-pg-note tv-pg-pad">Nothing redeemed yet this week.</p>
          : <ul className="tv-rows">{data.topRewards.map((r) => <li key={r.id} className="tv-rowstatic">
              <span className="tv-rowbtn__main"><span className="tv-label">{r.name}</span></span>
              <span className="tv-meta">{r.count.toLocaleString()}×</span>
            </li>)}</ul>}
      </Card>
    </div>
  </section>;
}
