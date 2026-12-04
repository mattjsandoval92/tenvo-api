/* v2 Club place: Check-in (find a member, then confirm) and Attendance (who came to each event).
   Lookup, scanning and confirmation behave exactly as the old ClubPanels; only the screen changed. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { BrowserQRCodeReader, type IScannerControls } from "@zxing/browser";
import { CalendarDays, Download, ScanLine, UserSearch } from "lucide-react";
import { api } from "../api";
import { Badge, Button, Card, DataTable, EmptyState, Field, Message, Segmented, type Column, Select, LoadingRows, BackLink } from "./index";
import "./pages.css";

type Ev = { id: string; title: string; startAt: string; endAt: string; locationId?: string | null };
type Lookup = { member: { id: string; name: string }; membership: { id: string; tier: string; status: string; currentPeriodEnd: string; cancelAtPeriodEnd: boolean } | null; eligible: boolean; alreadyCheckedIn: boolean };
const msg = (e: unknown) => { const m = (e as Error).message; return /429|rate|too many/i.test(m) ? "Too many attempts. Wait a moment and try again." : m; };
const eventLabel = (ev: Ev) => `${ev.title} · ${new Date(ev.startAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
const cap = (s?: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");

export function CheckInPage() {
  const [events, setEvents] = useState<Ev[]>();
  const [eventId, setEventId] = useState("");
  const [kind, setKind] = useState<"code" | "phone">("code");
  const [value, setValue] = useState("");
  const [result, setResult] = useState<Lookup>();
  const [error, setError] = useState(""), [done, setDone] = useState("");
  const [busy, setBusy] = useState(false), [scanning, setScanning] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const controls = useRef<IScannerControls | null>(null);
  const gen = useRef(0);
  const eventRef = useRef("");
  eventRef.current = eventId;

  useEffect(() => { api<{ events: Ev[] }>("/api/staff/club/events").then((d) => { setEvents(d.events); if (d.events[0]) setEventId(d.events[0].id); }).catch((c) => { setEvents([]); setError(msg(c)); }); }, []);
  const stop = () => { gen.current++; controls.current?.stop(); controls.current = null; const s = video.current?.srcObject as MediaStream | null; s?.getTracks().forEach((t) => t.stop()); if (video.current) video.current.srcObject = null; setScanning(false); };
  useEffect(() => stop, []);

  async function lookup(k: string, v: string) {
    setBusy(true); setError(""); setDone(""); setResult(undefined);
    const lookupEvent = eventRef.current;
    const body: Record<string, string> = { [k]: v.trim() };
    if (lookupEvent) body.eventId = lookupEvent;
    try {
      const response = await api<Lookup>("/api/staff/club/lookup", { method: "POST", body: JSON.stringify(body) });
      if (eventRef.current === lookupEvent) setResult(response);
    } catch (c) { if (eventRef.current === lookupEvent) setError(msg(c)); } finally { setBusy(false); }
  }
  function submit(e: FormEvent) { e.preventDefault(); if (value.trim()) lookup(kind, value); }
  async function start() {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) { setError("Camera unavailable. Enter the code or phone instead."); return; }
    const my = ++gen.current;
    try {
      setScanning(true);
      const c = await new BrowserQRCodeReader().decodeFromVideoDevice(undefined, video.current!, (res) => {
        if (res && gen.current === my) { const t = res.getText(); stop(); lookup("qrToken", t); }
      });
      if (gen.current !== my) { c.stop(); return; }
      controls.current = c;
    } catch { if (gen.current === my) stop(); setError("Camera permission denied or unavailable. Enter the code or phone instead."); }
  }
  async function confirm() {
    if (!result || !eventId) return;
    setBusy(true); setError("");
    try {
      const r = await api<{ duplicate: boolean }>("/api/staff/club/check-ins", { method: "POST", body: JSON.stringify({ eventId, memberId: result.member.id, confirm: true }) });
      setDone(r.duplicate ? `${result.member.name} was already checked in. Nothing was added.` : `${result.member.name} is checked in.`); setResult(undefined); setValue("");
    } catch (c) { setError(msg(c)); } finally { setBusy(false); }
  }
  if (!events) return <LoadingRows label="Loading events" />;
  const canConfirm = !!result && result.eligible && !result.alreadyCheckedIn && !!eventId && !busy;
  const pickEvent = (id: string) => { setEventId(id); setResult(undefined); setDone(""); setError(""); };

  return <div className="tv-pg tv-pg--wide">
    <div className="tv-pg-split">
      <Card title="Find a member">
        <div className="tv-pg-form">
          {events.length === 0
            ? <p className="tv-pg-note">No upcoming events. Add one under Content, then check members in here.</p>
            : <Select label="Event" value={eventId} onChange={(e) => pickEvent(e.target.value)}><option value="">Choose an event</option>{events.map((ev) => <option key={ev.id} value={ev.id}>{eventLabel(ev)}</option>)}</Select>}
          <video ref={video} className="tv-pg-camera" muted playsInline style={{ display: scanning ? "block" : "none" }} />
          {scanning ? <Button onClick={stop}>Stop camera</Button> : <Button icon={<ScanLine size={16} aria-hidden />} onClick={start}>Scan member's code</Button>}
          <div className="tv-field"><span className="tv-field__label">Or look up by</span><Segmented label="Look up by" value={kind} onChange={(k) => { setKind(k); setValue(""); }} options={[{ value: "code", label: "Member code" }, { value: "phone", label: "Phone" }]} /></div>
          <form className="tv-pg-inline" onSubmit={submit}>
            <Field label={kind === "code" ? "Member code" : "Phone number"} value={value} onChange={(e) => setValue(e.target.value)} inputMode={kind === "code" ? "numeric" : "tel"} placeholder={kind === "code" ? "0001" : "(555) 555-0123"} autoComplete="off" />
            <Button type="submit" variant="primary" disabled={busy || !value.trim()}>{busy && !result ? "Looking up…" : "Look up"}</Button>
          </form>
          {error && <Message>{error}</Message>}{done && <Message tone="ok">{done}</Message>}
        </div>
      </Card>
      <Card title="Confirm check-in">
        {!result ? <EmptyState icon={<UserSearch size={28} aria-hidden />} title="No member yet" body="Look someone up. Nothing is recorded until you confirm." />
          : <div className="tv-pg-form">
            <div className="tv-pg-head"><h2>{result.member.name}</h2><div className="tv-pg-actions">{result.eligible ? <Badge tone="success">Eligible</Badge> : <Badge tone="danger">Not eligible</Badge>}{result.alreadyCheckedIn && <Badge tone="info">Already checked in</Badge>}</div></div>
            <dl className="tv-pg-dl tv-pg-dl--flush">
              <div><dt>Tier</dt><dd>{result.membership?.tier ?? "None"}</dd></div>
              <div><dt>Status</dt><dd>{cap(result.membership?.status) || "No membership"}</dd></div>
              <div><dt>Paid through</dt><dd>{result.membership ? new Date(result.membership.currentPeriodEnd).toLocaleDateString() : "—"}</dd></div>
            </dl>
            {result.membership?.cancelAtPeriodEnd && <p className="tv-pg-note">Cancels at the end of this period.</p>}
            {!eventId && <Message>Choose an event first.</Message>}
            <div className="tv-pg-actions"><Button variant="primary" disabled={!canConfirm} onClick={confirm}>Confirm check-in</Button><Button onClick={() => setResult(undefined)}>Cancel</Button></div>
          </div>}
      </Card>
    </div>
  </div>;
}

type Row = { id: string; eventId: string; eventTitle: string; memberName: string; tier: string; membershipStatus: string; checkedInAt: string; staffName: string };
export function AttendancePage() {
  const [events, setEvents] = useState<Ev[]>();
  const [eventId, setEventId] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => { api<{ events: Ev[] }>("/api/staff/club/events").then((d) => { setEvents(d.events); if (d.events[0]) setEventId(d.events[0].id); }).catch((c) => { setEvents([]); setError(msg(c)); }); }, []);
  useEffect(() => {
    let current = true;
    setRows([]); setTotal(0);
    if (!eventId) return;
    api<{ attendance: Row[]; total: number }>(`/api/admin/club/attendance?eventId=${encodeURIComponent(eventId)}`)
      .then((d) => { if (current) { setRows(d.attendance); setTotal(d.total); setError(""); } })
      .catch((c) => { if (current) setError(msg(c)); });
    return () => { current = false; };
  }, [eventId]);
  function csv() {
    const q = (v: string) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const text = [["Event", "Member", "Tier", "Status", "Checked in", "Staff"].join(","), ...rows.map((r) => [r.eventTitle, r.memberName, r.tier, r.membershipStatus, r.checkedInAt, r.staffName].map(q).join(","))].join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = "attendance.csv"; a.click(); URL.revokeObjectURL(a.href);
  }
  if (!events) return <LoadingRows label="Loading events" />;
  const columns: Column<Row>[] = [
    { key: "member", label: "Member", primary: true, render: (r) => r.memberName },
    { key: "tier", label: "Tier", render: (r) => r.tier || "—" },
    { key: "status", label: "Status", render: (r) => cap(r.membershipStatus) || "—" },
    { key: "at", label: "Checked in", render: (r) => new Date(r.checkedInAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) },
    { key: "staff", label: "By", render: (r) => r.staffName || "—" },
  ];
  return <div className="tv-pg tv-pg--wide">
    <div className="tv-pg-toolbar">
      {events.length > 0 && <Select label="Event" value={eventId} onChange={(e) => setEventId(e.target.value)}>{events.map((ev) => <option key={ev.id} value={ev.id}>{eventLabel(ev)}</option>)}</Select>}
      <Button icon={<Download size={16} aria-hidden />} onClick={csv} disabled={!rows.length}>Download CSV</Button>
    </div>
    {error && <Message>{error}</Message>}
    <Card title={eventId ? `${total} ${total === 1 ? "check-in" : "check-ins"}` : "Attendance"}>
      {events.length === 0 ? <EmptyState icon={<CalendarDays size={28} aria-hidden />} title="No events yet" body="Add an event under Content. Check-ins for it show here." />
        : rows.length === 0 ? <EmptyState icon={<CalendarDays size={28} aria-hidden />} title="No check-ins yet" body="Members you check in to this event show here." />
        : <div className="tv-pg-table"><DataTable columns={columns} rows={rows} rowKey={(r) => r.id} /></div>}
    </Card>
  </div>;
}
