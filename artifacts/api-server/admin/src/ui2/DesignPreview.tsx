/* Platform-admin-only preview of Tenvo Service UI v2 (admin ?panel=design). Owners never see it.
   Shows every v2 component, with the Bars table fed by the live public feed. */
import { useEffect, useState } from "react";
import { Bell, Home, Megaphone, Settings2, Thermometer, Users, CalendarDays } from "lucide-react";
import { Badge, BarRow, BusinessMark, Button, Card, Chip, DataTable, EmptyState, Field, Money, NavItem, PageHeader, Segmented, StatTile, Stepper, TabBar, TabItem, TempPill, TextArea, TopBar, TvRoot, VideoTile, tempWord, type Column } from "./index";

type Bar = { id: string; name: string; city: string; reading: { temperature: number; measuredAt: string | null } | null; verified: boolean };

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return <section style={{ display: "grid", gap: 12 }}>
    <div><h2 className="tv-heading" style={{ margin: 0 }}>{title}</h2>{note && <p className="tv-body-sm tv-muted" style={{ margin: "4px 0 0", maxWidth: "70ch" }}>{note}</p>}</div>
    {children}
  </section>;
}
const row = { display: "flex", flexWrap: "wrap" as const, gap: 12, alignItems: "center" };

export function DesignPreview() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"all" | "cold" | "warm">("all");
  const [sort, setSort] = useState<"coldest" | "name">("coldest");
  const [temp, setTemp] = useState(27);
  useEffect(() => {
    fetch("/api/public/cold-beer/bars").then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Feed answered ${r.status}`))))
      .then((d: { bars: Bar[] }) => setBars(d.bars)).catch((e: Error) => setError(e.message));
  }, []);
  const shown = (bars ?? [])
    .filter((b) => filter === "all" || (filter === "cold" ? (b.reading?.temperature ?? 99) <= 35 : (b.reading?.temperature ?? 0) > 35))
    .sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name) : (a.reading?.temperature ?? 99) - (b.reading?.temperature ?? 99)));
  const cold = (bars ?? []).filter((b) => (b.reading?.temperature ?? 99) <= 35).length;
  const columns: Array<Column<Bar>> = [
    { key: "reading", label: "Reading", width: 96, render: (b) => <TempPill size="sm" value={b.reading?.temperature} /> },
    { key: "bar", label: "Bar", primary: true, render: (b) => b.name },
    { key: "city", label: "City", width: 200, render: (b) => b.city },
    { key: "status", label: "Status", width: 140, render: (b) => (b.verified ? <Badge tone="success">Verified</Badge> : <Badge>Unverified</Badge>) },
    { key: "word", label: "Verdict", width: 160, render: (b) => (b.reading ? tempWord(b.reading.temperature) : "No reading") },
  ];
  const nav: Array<[string, React.ReactNode]> = [["Today", <Home size={18} />], ["Bars", <Thermometer size={18} />], ["Members", <Users size={18} />], ["Content", <Megaphone size={18} />], ["Settings", <Settings2 size={18} />]];

  return <TvRoot dark={dark} className="tv-preview">
    <div style={{ borderRadius: 8, overflow: "hidden", border: "1px solid var(--tv-border)" }}>
      <TopBar initials="MS" />
      <div style={{ display: "grid", gridTemplateColumns: "232px minmax(0,1fr)" }}>
        <aside style={{ borderRight: "1px solid var(--tv-border)", padding: 12, display: "grid", alignContent: "start", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 8px" }}><BusinessMark initials="CB" /><span className="tv-label">Cold Beer</span></div>
          <div className="tv-nav">{nav.map(([l, i]) => <NavItem key={l} icon={i} label={l} active={l === "Bars"} />)}</div>
        </aside>
        <main style={{ padding: "28px 32px", display: "grid", gap: 40, minWidth: 0 }}>
          <PageHeader title="Design system v2" status="Tenvo Service UI, live components. Platform admins only; owners never see this page."
            actions={<><Button size="sm" variant="secondary" onClick={() => setDark((d) => !d)}>{dark ? "Light" : "Dark"} preview</Button><Button size="sm" variant="primary">Primary action</Button></>} />

          <Section title="Bars table" note={bars ? `Live from /api/public/cold-beer/bars: ${bars.length} bars.` : error ? `Could not load the feed: ${error}` : "Loading the live feed…"}>
            <div style={row}>
              <Chip selected={filter === "all"} count={bars?.length} onClick={() => setFilter("all")}>All</Chip>
              <Chip selected={filter === "cold"} count={cold} onClick={() => setFilter("cold")}>35° and under</Chip>
              <Chip selected={filter === "warm"} count={bars ? bars.length - cold : undefined} onClick={() => setFilter("warm")}>Warmer</Chip>
              <div style={{ flex: 1 }} />
              <div style={{ width: 240 }}><Segmented label="Sort" value={sort} onChange={setSort} options={[{ value: "coldest", label: "Coldest" }, { value: "name", label: "Name" }]} /></div>
            </div>
            <Card>
              {bars && shown.length > 0
                ? <DataTable columns={columns} rows={shown.slice(0, 10)} rowKey={(b) => b.id} onRowClick={() => undefined} footer={<><span>{Math.min(10, shown.length)} of {shown.length} results</span><Button size="sm">Previous</Button><Button size="sm">Next</Button></>} />
                : <EmptyState icon={<Thermometer size={24} />} title={error ? "The feed did not load" : "Loading bars"} body={error || "Bars appear here as soon as the feed answers."} />}
            </Card>
          </Section>

          <Section title="Stat tiles" note="Today only. Counts and temperatures in sans; money is the only thing in mono.">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 16 }}>
              <StatTile label="Readings this week" value="12" trend={[3, 4, 3, 6, 5, 8, 7, 10, 12]} note="4 more than last week" direction="up" />
              <StatTile label="Due for a recheck" value="18" trend={[10, 12, 11, 14, 15, 16, 18]} note="Not checked in 60 days" />
              <StatTile label="Coldest this week" value="27°" note="Geezer's, Santa Fe Springs" />
              <StatTile label="Platform fee" value={<Money cents={12500} large />} note="Per business, per month" />
            </div>
          </Section>

          <Section title="Buttons, badges, chips">
            <div style={row}>{(["primary", "secondary", "ghost", "danger"] as const).map((v) => <Button key={v} variant={v} size="sm">{v[0].toUpperCase() + v.slice(1)}</Button>)}</div>
            <div style={row}><Button variant="primary">Save reading</Button><Button variant="secondary">Save draft</Button><Button variant="primary" size="lg">Publish</Button></div>
            <div style={row}><Badge tone="success">Published</Badge><Badge>Draft</Badge><Badge tone="info">Scheduled</Badge><Badge tone="warning">Recheck</Badge><Badge tone="danger">Failed</Badge><Badge tone="brand">Partner</Badge></div>
            <div style={row}><Chip touch selected>All</Chip><Chip touch>35° and under</Chip><Chip touch>Needs a recheck</Chip></div>
          </Section>

          <Section title="Temperature" note="Same four tiers as the customer app.">
            <div style={row}>{[28, 34, 38, 43].map((t) => <TempPill key={t} value={t} />)}{[28, 34, 38, 43].map((t) => <TempPill key={`s${t}`} size="sm" value={t} />)}<TempPill value={null} /></div>
          </Section>

          <Section title="Phone patterns" note="Bar rows, the reading stepper, one video per bar, and the tab bar.">
            <div style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "flex-start" }}>
              <div style={{ width: 390, border: "1px solid var(--tv-border)", borderRadius: 28, overflow: "hidden", background: "var(--tv-canvas)" }}>
                <div style={{ padding: "20px 16px 12px" }}><h1 className="tv-title" style={{ margin: 0 }}>Bars</h1><span className="tv-meta tv-faint">{bars?.length ?? 134} bars · Cold Beer</span></div>
                {(bars ?? []).slice(0, 4).map((b) => <BarRow key={b.id} name={b.name} detail={b.city} when="4 Nov" temperature={b.reading?.temperature ?? null} />)}
                <TabBar>{nav.map(([l, i]) => <TabItem key={l} icon={i} label={l} active={l === "Bars"} />)}</TabBar>
              </div>
              <div style={{ width: 390, display: "grid", gap: 16, padding: 24, border: "1px solid var(--tv-border)", borderRadius: 16, background: "var(--tv-raised)", boxShadow: "var(--tv-shadow-raised)" }}>
                <div><h2 className="tv-heading" style={{ margin: 0 }}>Geezer's</h2><p className="tv-body-sm tv-muted" style={{ margin: "4px 0 0" }}>Santa Fe Springs · Last reading 28° on 4 Nov</p></div>
                <Stepper value={temp} onChange={setTemp} />
                <div style={{ textAlign: "center" }}><Badge tone="info">{tempWord(temp)} · shows in the app</Badge></div>
                <Button variant="primary" size="lg" block>Save reading</Button>
                <div style={{ display: "flex", gap: 10 }}><VideoTile duration="0:24" /><VideoTile progress={64} /><VideoTile onAdd={() => undefined} /></div>
                <p className="tv-body-sm tv-faint" style={{ margin: 0 }}>One video per bar. Uploading a new one replaces the old.</p>
              </div>
            </div>
          </Section>

          <Section title="Forms">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: 16, maxWidth: 900 }}>
              <Field label="Bar name" defaultValue="Geezer's" help="As customers know it." />
              <Field label="Phone number" type="tel" defaultValue="(562) 555" error="Enter all 10 digits." />
              <TextArea label="Update text" defaultValue="Capri Bar in Orange came in at 30° tonight." />
            </div>
          </Section>

          <Section title="Empty state">
            <Card><EmptyState icon={<CalendarDays size={24} />} title="No events yet" body="Add your first one and it shows in the app as soon as you publish." action={<Button variant="primary" size="sm">Create event</Button>} /></Card>
          </Section>
          <p className="tv-meta tv-faint" style={{ margin: 0 }}><Bell size={12} aria-hidden /> Source of truth: Figma "Tenvo — Dashboard Overhaul", pages 03 and 04.</p>
        </main>
      </div>
    </div>
  </TvRoot>;
}
