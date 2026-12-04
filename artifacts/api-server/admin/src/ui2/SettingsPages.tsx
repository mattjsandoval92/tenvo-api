/* v2 Settings place: Business settings, Locations and Staff. Same API calls as the old panels; lists open
   a page per item instead of editing in a side form, and browser prompts are replaced by inline forms. */
import { useEffect, useState, type FormEvent, type ReactNode, type SelectHTMLAttributes } from "react";
import { ArrowLeft, MapPin, Plus, Users } from "lucide-react";
import { api } from "../api";
import { Badge, Button, Card, EmptyState, Field, Segmented } from "./index";
import "./pages.css";

type Row = Record<string, any>;
const errText = (e: unknown) => (e as Error).message || "Something went wrong. Try again.";

export function Msg({ error, ok }: { error?: string; ok?: string }) {
  return <>{error && <p className="tv-pg-msg tv-pg-msg--error" role="alert">{error}</p>}{ok && <p className="tv-pg-msg tv-pg-msg--ok" role="status">{ok}</p>}</>;
}
export function Select({ label, help, children, ...rest }: { label: string; help?: string; children: ReactNode } & SelectHTMLAttributes<HTMLSelectElement>) {
  return <label className="tv-field"><span className="tv-field__label">{label}</span><select className="tv-field__control tv-pg-select" {...rest}>{children}</select>{help && <span className="tv-field__help">{help}</span>}</label>;
}
export function Back({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" className="tv-pg-back" onClick={onClick}><ArrowLeft size={16} aria-hidden />{label}</button>;
}
export function Loading({ label }: { label: string }) {
  return <div className="tv-pg-skel" role="status" aria-label={label}><span /><span /><span /></div>;
}
const shortDate = (iso?: string | null) => iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "Never";

/* ---------- Business settings ---------- */

const MODULE_LABELS: Record<string, string> = { club: "Club memberships", points: "Loyalty points", square: "Square", shift4: "Shift4 POS" };
const LAYOUTS: Array<[string, string]> = [["hero_pass", "Hero pass"], ["catalog_first", "Catalog first"], ["sunlit-welcome", "Sunlit welcome"], ["neon-catalog", "Neon catalog"]];

export function BusinessSettingsPage({ role, onSaved }: { role: string; onSaved?: () => void }) {
  const [settings, setSettings] = useState<Row>();
  const [error, setError] = useState(""), [ok, setOk] = useState(""), [saving, setSaving] = useState(false);
  useEffect(() => { api<{ settings: Row }>("/api/admin/settings").then((p) => setSettings(p.settings)).catch((e) => setError(errText(e))); }, []);
  if (!settings) return error ? <Msg error={error} /> : <Loading label="Loading settings" />;
  const canEdit = role === "owner" || role === "platform_admin";
  const features = [...(settings.modules ?? []).map((m: string) => MODULE_LABELS[m] ?? m), ...(settings.coldBeer ? ["Cold Beer Tracker"] : [])];
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    setSaving(true); setError(""); setOk("");
    try { await api("/api/admin/settings", { method: "PATCH", body: JSON.stringify({ name: settings.name, homeLayout: settings.homeLayout }) }); setOk("Saved."); onSaved?.(); }
    catch (e) { setError(errText(e)); } finally { setSaving(false); }
  }
  return <div className="tv-pg">
    <Card title="Your business">
      <form className="tv-pg-form" onSubmit={save}>
        <div className="tv-pg-grid2">
          <Field label="Business name" value={settings.name ?? ""} onChange={(e) => setSettings({ ...settings, name: e.target.value })} required minLength={2} maxLength={100} disabled={!canEdit} />
          <Select label="Member app home screen" value={settings.homeLayout} onChange={(e) => setSettings({ ...settings, homeLayout: e.target.value })} disabled={!canEdit}>{LAYOUTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
        </div>
        <Msg error={error} ok={ok} />
        {canEdit ? <div className="tv-pg-actions"><Button type="submit" variant="primary" disabled={saving}>{saving ? "Saving…" : "Save changes"}</Button></div>
          : <p className="tv-pg-note">Only owners can change these.</p>}
      </form>
    </Card>
    <Card title="Payments">
      <div className="tv-pg-row">
        <div><strong>Stripe</strong><span className="tv-pg-sub">{settings.stripe?.connected ? (settings.stripe.onboardingComplete ? "Members can pay for memberships." : "Connected. Finish Stripe onboarding to take payments.") : "Connect Stripe to take membership payments."}</span></div>
        {settings.stripe?.connected ? <Badge tone={settings.stripe.onboardingComplete ? "success" : "warning"}>{settings.stripe.onboardingComplete ? "Connected" : "Onboarding"}</Badge> : <Badge>Not connected</Badge>}
      </div>
    </Card>
    <section data-testid="settings-program"><Card title="Set up by Tenvo">
      <dl className="tv-pg-dl">
        <div><dt>Program</dt><dd>{settings.operatingMode === "club" ? "Club memberships" : "Memberships and rewards"}</dd></div>
        <div><dt>Features</dt><dd>{features.length ? features.join(", ") : "Core pages"}</dd></div>
      </dl>
      <p className="tv-pg-note tv-pg-pad">To change your program, member-app tabs or features, contact Tenvo.</p>
    </Card></section>
  </div>;
}

/* ---------- Locations ---------- */

const TIMEZONES = ["America/Los_Angeles", "America/Denver", "America/Phoenix", "America/Chicago", "America/New_York", "America/Anchorage", "Pacific/Honolulu", "UTC"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const localZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };
type Loc = { name: string; kind: "fixed" | "mobile"; address: string; timezone: string; active: boolean; sortOrder: number };
const newLoc = (): Loc => ({ name: "", kind: "fixed", address: "", timezone: localZone(), active: true, sortOrder: 0 });

export function LocationsPage() {
  const [rows, setRows] = useState<Row[]>();
  const [open, setOpen] = useState<string | "new" | null>(null);
  const [error, setError] = useState("");
  const load = () => api<{ locations: Row[] }>("/api/admin/locations").then((r) => setRows(r.locations)).catch((e) => setError(errText(e)));
  useEffect(() => { load(); }, []);
  if (!rows) return error ? <Msg error={error} /> : <Loading label="Loading locations" />;
  if (open) return <LocationDetail id={open === "new" ? null : open} row={rows.find((r) => r.id === open)} onBack={() => { setOpen(null); load(); }} onCreated={(id) => { load(); setOpen(id); }} />;
  const active = rows.filter((r) => r.active), inactive = rows.filter((r) => !r.active);
  return <div className="tv-pg">
    <Card title="Locations" action={<Button size="sm" variant="primary" icon={<Plus size={16} aria-hidden />} onClick={() => setOpen("new")}>Add location</Button>}>
      {rows.length === 0 ? <EmptyState icon={<MapPin size={28} aria-hidden />} title="No locations yet" body="Add the places members visit. Mobile locations, like a truck, get a weekly schedule." action={<Button variant="primary" onClick={() => setOpen("new")}>Add location</Button>} />
        : <ul className="tv-pg-list">{[...active, ...inactive].map((r) => <li key={r.id}><button type="button" className="tv-pg-item" onClick={() => setOpen(r.id)}>
          <span className="tv-pg-item__main"><strong>{r.name}</strong><span>{r.address || (r.kind === "mobile" ? "Moves on a weekly schedule" : "No address")}</span></span>
          <span className="tv-pg-item__meta">{r.kind === "mobile" ? "Mobile" : "Fixed"}</span>
          <span className="tv-pg-item__end">{r.active ? <Badge tone="success">Open</Badge> : <Badge>Closed</Badge>}</span>
        </button></li>)}</ul>}
    </Card>
  </div>;
}

function LocationDetail({ id, row, onBack, onCreated }: { id: string | null; row?: Row; onBack: () => void; onCreated: (id: string) => void }) {
  const [draft, setDraft] = useState<Loc>(row ? { name: row.name, kind: row.kind, address: row.address ?? "", timezone: row.timezone, active: row.active, sortOrder: row.sortOrder ?? 0 } : newLoc());
  const [schedule, setSchedule] = useState<Row[]>([]);
  const [error, setError] = useState(""), [ok, setOk] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { if (id) api<{ schedule: Row[] }>(`/api/admin/locations/${id}`).then((d) => setSchedule(d.schedule)).catch((e) => setError(errText(e))); }, [id]);
  const zones = TIMEZONES.includes(draft.timezone) ? TIMEZONES : [draft.timezone, ...TIMEZONES];
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setOk("");
    try {
      const r = await api<{ location: Row }>(id ? `/api/admin/locations/${id}` : "/api/admin/locations", { method: id ? "PATCH" : "POST", body: JSON.stringify({ ...draft, address: draft.address.trim() || null }) });
      if (!id) onCreated(r.location.id); else setOk("Saved.");
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }
  async function saveSchedule() {
    setBusy(true); setError(""); setOk("");
    try { const r = await api<{ schedule: Row[] }>(`/api/admin/locations/${id}/schedule`, { method: "POST", body: JSON.stringify({ schedule: schedule.map((s) => ({ ...s, address: s.address?.trim() || null })) }) }); setSchedule(r.schedule); setOk("Schedule saved."); }
    catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }
  async function setOpenState(active: boolean) {
    if (!id) return;
    if (!active && !confirm(`Close ${draft.name}? Members stop seeing it. Its history is kept and you can reopen it.`)) return;
    setBusy(true); setError(""); setOk("");
    try {
      if (active) await api(`/api/admin/locations/${id}`, { method: "PATCH", body: JSON.stringify({ active: true }) });
      else await api(`/api/admin/locations/${id}`, { method: "DELETE" });
      setDraft({ ...draft, active }); setOk(active ? "Reopened." : "Closed.");
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }
  const slot = (i: number, patch: Row) => setSchedule(schedule.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return <div className="tv-pg">
    <Back label="Locations" onClick={onBack} />
    <div className="tv-pg-head"><h2>{id ? draft.name || "Location" : "Add location"}</h2>{id && (draft.active ? <Badge tone="success">Open</Badge> : <Badge>Closed</Badge>)}</div>
    <Msg error={error} ok={ok} />
    <Card title="Details">
      <form className="tv-pg-form" onSubmit={save}>
        <Field label="Name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={160} />
        <div className="tv-field"><span className="tv-field__label">Type</span><Segmented label="Location type" value={draft.kind} onChange={(kind) => setDraft({ ...draft, kind })} options={[{ value: "fixed", label: "Fixed address" }, { value: "mobile", label: "Mobile" }]} /></div>
        <Field label="Address" value={draft.address} onChange={(e) => setDraft({ ...draft, address: e.target.value })} maxLength={500} help={draft.kind === "mobile" ? "Optional. Add where it parks in the weekly schedule." : undefined} />
        <Select label="Time zone" value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })}>{zones.map((z) => <option key={z} value={z}>{z.replace("_", " ")}</option>)}</Select>
        <div className="tv-pg-actions"><Button type="submit" variant="primary" disabled={busy}>{id ? "Save changes" : "Add location"}</Button></div>
      </form>
    </Card>
    {id && draft.kind === "mobile" && row?.kind === "mobile" && <Card title="Weekly schedule" action={<Button size="sm" icon={<Plus size={16} aria-hidden />} onClick={() => setSchedule([...schedule, { weekday: 1, venueName: "", address: "", startTime: "09:00", endTime: "17:00", active: true }])}>Add time</Button>}>
      {schedule.length === 0 ? <p className="tv-pg-note tv-pg-pad">No times yet. Add when and where this location is open each week.</p>
        : <ul className="tv-pg-slots">{schedule.map((s, i) => <li key={i}>
          <Select label="Day" value={s.weekday} onChange={(e) => slot(i, { weekday: Number(e.target.value) })}>{DAYS.map((d, n) => <option key={d} value={n}>{d}</option>)}</Select>
          <Field label="Opens" type="time" value={s.startTime} onChange={(e) => slot(i, { startTime: e.target.value })} />
          <Field label="Closes" type="time" value={s.endTime} onChange={(e) => slot(i, { endTime: e.target.value })} />
          <Field label="Venue" value={s.venueName} onChange={(e) => slot(i, { venueName: e.target.value })} required maxLength={160} />
          <Button size="sm" variant="ghost" aria-label={`Remove ${DAYS[s.weekday]} ${s.startTime}`} onClick={() => setSchedule(schedule.filter((_, j) => j !== i))}>Remove</Button>
        </li>)}</ul>}
      <div className="tv-pg-actions tv-pg-pad"><Button variant="primary" disabled={busy} onClick={saveSchedule}>Save schedule</Button></div>
    </Card>}
    {id && draft.kind === "mobile" && row?.kind !== "mobile" && <p className="tv-pg-note">Save the change to Mobile, then add its weekly schedule here.</p>}
    {id && <div className="tv-pg-danger">{draft.active
      ? <><span>Closing hides this location from members and keeps its history.</span><Button variant="danger" size="sm" disabled={busy} onClick={() => setOpenState(false)}>Close location</Button></>
      : <><span>This location is closed. Members don't see it.</span><Button size="sm" disabled={busy} onClick={() => setOpenState(true)}>Reopen location</Button></>}</div>}
  </div>;
}

/* ---------- Staff ---------- */

const ROLES: Array<[string, string, string]> = [
  ["staff", "Staff", "Uses the check-in app only."],
  ["manager", "Manager", "Runs the dashboard day to day. Can't change billing, staff or business settings."],
  ["owner", "Owner", "Everything, including billing and staff."],
];
const roleLabel = (r: string) => ROLES.find(([v]) => v === r)?.[1] ?? r;

export function StaffPage({ role, meId }: { role: string; meId: string }) {
  const [rows, setRows] = useState<Row[]>();
  const [open, setOpen] = useState<string | "new" | null>(null);
  const [error, setError] = useState("");
  const canEdit = role === "owner" || role === "platform_admin";
  const load = () => api<{ staff: Row[] }>("/api/admin/staff").then((r) => setRows(r.staff)).catch((e) => setError(errText(e)));
  useEffect(() => { load(); }, []);
  if (!rows) return error ? <Msg error={error} /> : <Loading label="Loading staff" />;
  if (open === "new") return <AddStaff onBack={() => setOpen(null)} onCreated={() => { load(); setOpen(null); }} />;
  const person = open ? rows.find((r) => r.id === open) : undefined;
  if (person) return <StaffDetail person={person} canEdit={canEdit} isMe={person.id === meId} onBack={() => setOpen(null)} onChanged={load} />;
  const sorted = [...rows].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  return <div className="tv-pg">
    <Card title="Team" action={canEdit && <Button size="sm" variant="primary" icon={<Plus size={16} aria-hidden />} onClick={() => setOpen("new")}>Add staff member</Button>}>
      {rows.length === 0 ? <EmptyState icon={<Users size={28} aria-hidden />} title="No staff yet" body="Add the people who check members in and run the business with you." />
        : <ul className="tv-pg-list">{sorted.map((r) => <li key={r.id}><button type="button" className="tv-pg-item" onClick={() => setOpen(r.id)}>
          <span className="tv-pg-item__main"><strong>{r.name}{r.id === meId ? " (you)" : ""}</strong><span>{r.email}</span></span>
          <span className="tv-pg-item__meta">{roleLabel(r.role)} · Last signed in {shortDate(r.lastLoginAt)}</span>
          <span className="tv-pg-item__end">{r.active ? <Badge tone="success">Active</Badge> : <Badge>Turned off</Badge>}</span>
        </button></li>)}</ul>}
    </Card>
    {!canEdit && <p className="tv-pg-note">Only owners can add staff or change their access.</p>}
  </div>;
}

function StaffDetail({ person, canEdit, isMe, onBack, onChanged }: { person: Row; canEdit: boolean; isMe: boolean; onBack: () => void; onChanged: () => void }) {
  const [roleValue, setRoleValue] = useState(person.role);
  const [password, setPassword] = useState(""), [pin, setPin] = useState("");
  const [error, setError] = useState(""), [ok, setOk] = useState(""), [busy, setBusy] = useState(false);
  async function run(work: () => Promise<unknown>, done: string) {
    setBusy(true); setError(""); setOk("");
    try { await work(); setOk(done); onChanged(); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }
  const patch = (values: Row, done: string) => run(() => api(`/api/admin/staff/${person.id}`, { method: "PATCH", body: JSON.stringify(values) }), done);
  return <div className="tv-pg">
    <Back label="Team" onClick={onBack} />
    <div className="tv-pg-head"><div><h2>{person.name}</h2><p className="tv-pg-sub">{person.email} · Last signed in {shortDate(person.lastLoginAt)}</p></div>{person.active ? <Badge tone="success">Active</Badge> : <Badge>Turned off</Badge>}</div>
    <Msg error={error} ok={ok} />
    <Card title="Role">
      <div className="tv-pg-form">
        <fieldset className="tv-pg-radios" disabled={!canEdit || isMe || busy}>
          <legend className="tv-pg-sr">Role for {person.name}</legend>
          {ROLES.map(([value, label, detail]) => <label key={value} className="tv-pg-radio"><input type="radio" name="role" value={value} checked={roleValue === value} onChange={() => setRoleValue(value)} /><span><strong>{label}</strong><span>{detail}</span></span></label>)}
        </fieldset>
        {isMe && <p className="tv-pg-note">You can't change your own role.</p>}
        {canEdit && !isMe && <div className="tv-pg-actions"><Button variant="primary" disabled={busy || roleValue === person.role} onClick={() => patch({ role: roleValue }, "Role updated.")}>Save role</Button></div>}
      </div>
    </Card>
    {canEdit && <Card title="Sign-in">
      <div className="tv-pg-form">
        <form className="tv-pg-inline" onSubmit={(e) => { e.preventDefault(); run(() => api(`/api/admin/staff/${person.id}/reset-password`, { method: "POST", body: JSON.stringify({ password }) }), "Password changed. Tell them the new one in person."); setPassword(""); }}>
          <Field label="New password" type="password" autoComplete="new-password" minLength={12} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} help="At least 12 characters." />
          <Button type="submit" disabled={busy || password.length < 12}>Set password</Button>
        </form>
        <form className="tv-pg-inline" onSubmit={(e) => { e.preventDefault(); run(() => api(`/api/admin/staff/${person.id}/reset-pin`, { method: "POST", body: JSON.stringify({ pin }) }), "PIN changed."); setPin(""); }}>
          <Field label="New PIN" inputMode="numeric" autoComplete="off" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} help="4 to 8 digits." />
          <Button type="submit" disabled={busy || pin.length < 4}>Set PIN</Button>
        </form>
      </div>
    </Card>}
    {canEdit && !isMe && <div className="tv-pg-danger">{person.active
      ? <><span>Turning off access signs {person.name} out and stops them signing in. You can turn it back on.</span><Button variant="danger" size="sm" disabled={busy} onClick={() => { if (confirm(`Turn off access for ${person.name}?`)) patch({ active: false }, "Access turned off."); }}>Turn off access</Button></>
      : <><span>{person.name} can't sign in.</span><Button size="sm" disabled={busy} onClick={() => patch({ active: true }, "Access turned back on.")}>Turn on access</Button></>}</div>}
  </div>;
}

function AddStaff({ onBack, onCreated }: { onBack: () => void; onCreated: () => void }) {
  const [draft, setDraft] = useState({ name: "", email: "", role: "staff", temporaryPassword: "" });
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  async function create(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try { await api("/api/admin/staff", { method: "POST", body: JSON.stringify({ ...draft, permissions: {} }) }); onCreated(); }
    catch (e) { setError(errText(e)); setBusy(false); }
  }
  return <div className="tv-pg">
    <Back label="Team" onClick={onBack} />
    <div className="tv-pg-head"><h2>Add staff member</h2></div>
    <Card>
      <form className="tv-pg-form tv-pg-pad" onSubmit={create}>
        <div className="tv-pg-grid2">
          <Field label="Name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={160} autoComplete="off" />
          <Field label="Email" type="email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} required autoComplete="off" />
        </div>
        <Select label="Role" value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value })} help={ROLES.find(([v]) => v === draft.role)?.[2]}>{ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
        <Field label="Temporary password" type="password" autoComplete="new-password" minLength={12} value={draft.temporaryPassword} onChange={(e) => setDraft({ ...draft, temporaryPassword: e.target.value })} required help="At least 12 characters. We don't email it: tell them in person. They can change it with Forgot password." />
        <Msg error={error} />
        <div className="tv-pg-actions"><Button type="submit" variant="primary" disabled={busy}>{busy ? "Adding…" : "Add staff member"}</Button><Button onClick={onBack}>Cancel</Button></div>
      </form>
    </Card>
  </div>;
}
