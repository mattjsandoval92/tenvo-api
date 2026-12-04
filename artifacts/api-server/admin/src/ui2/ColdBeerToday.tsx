/* v2 Today for a Cold Beer Tracker business: how the directory looks right now, what was logged lately,
   and which bars are due for a fresh reading. Every row opens that bar's page. */
import { useEffect, useMemo, useState } from "react";
import { Thermometer } from "lucide-react";
import { api } from "../api";
import { BarRow, Button, Card, EmptyState, LoadingRows, Message, StatTile } from "./index";
import { barF, RECHECK_DAYS, stale, undated, useBars, usePhone, when } from "./coldbeer-data";
import "./bars.css";

export function ColdBeerToday({ onOpenBar, onBars }: { onOpenBar: (id: string) => void; onBars: () => void }) {
  const { bars, error, reload } = useBars();
  const phone = usePhone();
  const [pushOn, setPushOn] = useState<number | null>(null);
  useEffect(() => { api<{ recipients: number }>("/api/admin/push").then((d) => setPushOn(d.recipients)).catch(() => setPushOn(null)); }, []);

  const stats = useMemo(() => {
    if (!bars) return null;
    const read = bars.filter((b) => barF(b) !== null);
    const cold = read.filter((b) => barF(b)! <= 35);
    const coldest = [...read].sort((a, b) => barF(a)! - barF(b)!)[0];
    const recent = bars.filter((b) => b.measured_at).sort((a, b) => Date.parse(b.measured_at!) - Date.parse(a.measured_at!)).slice(0, 6);
    // Visit next: dated readings that went stale first (oldest first), then bars that have never had a dated reading.
    const old = bars.filter(stale).sort((a, b) => Date.parse(a.measured_at!) - Date.parse(b.measured_at!));
    const noDate = bars.filter(undated);
    const recheck = [...old, ...noDate];
    const week = bars.filter((b) => b.measured_at && Date.now() - Date.parse(b.measured_at) < 7 * 864e5).length;
    return { read, cold, coldest, recent, recheck, old, noDate, week };
  }, [bars]);

  if (error && !bars) return <Message>{error} <Button size="sm" onClick={reload}>Try again</Button></Message>;
  if (!bars || !stats) return <LoadingRows label="Loading today" />;
  if (bars.length === 0) return <Card><EmptyState icon={<Thermometer size={24} aria-hidden />} title="No bars yet" body="Add your first bar and log a reading. It shows in the app within a minute." action={<Button variant="primary" size="sm" onClick={onBars}>Go to Bars</Button>} /></Card>;

  const row = (b: (typeof bars)[number]) => <BarRow key={b.id} name={b.name} detail={b.city || undefined} when={when(b.measured_at, b.source)} temperature={barF(b)} onClick={() => onOpenBar(b.id)} />;
  return <div className="tv-today">
    <div className="tv-today__stats">
      <StatTile label="Bars in the app" value={bars.length} note={`${stats.read.length} with a reading`} />
      <StatTile label="35° and under" value={stats.cold.length} note={stats.read.length ? `${Math.round((stats.cold.length / stats.read.length) * 100)}% of bars with a reading` : undefined} />
      <StatTile label="Needs a fresh reading" value={stats.recheck.length} note={stats.noDate.length ? `${stats.noDate.length} imported with no date · ${stats.old.length} over ${RECHECK_DAYS} days` : `No reading in the last ${RECHECK_DAYS} days`} />
      {stats.coldest
        ? <StatTile label="Coldest right now" value={`${barF(stats.coldest)}°`} note={`${stats.coldest.name}${stats.coldest.city ? `, ${stats.coldest.city}` : ""}`} />
        : <StatTile label="Notifications on" value={pushOn ?? "—"} note="Members who get your announcements" />}
    </div>
    <div className="tv-today__grid">
      <Card title="Logged lately" action={<span className="tv-meta tv-faint">{stats.week} this week</span>}>
        {stats.recent.length ? <div className="tv-barlist">{stats.recent.map(row)}</div> : <EmptyState title="Nothing logged yet" body="Readings you log show here first." />}
      </Card>
      <Card title="Visit next" action={stats.recheck.length > 6 ? <Button size="sm" variant="ghost" onClick={onBars}>See all {stats.recheck.length}</Button> : undefined}>
        {stats.recheck.length ? <div className="tv-barlist">{stats.recheck.slice(0, 6).map(row)}</div> : <EmptyState title="All caught up" body={`Every bar has a reading from the last ${RECHECK_DAYS} days.`} />}
      </Card>
    </div>
    {pushOn !== null && stats.coldest && <p className="tv-body-sm tv-muted">{pushOn === 1 ? "1 member gets" : `${pushOn} members get`} your announcements as notifications.</p>}
    {phone && <Button variant="primary" size="lg" block onClick={onBars}>Log a reading</Button>}
  </div>;
}
