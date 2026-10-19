import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { CalendarDays, Clock3, MapPin, Pencil, Plus, RotateCw, Search, X } from "lucide-react";
import { api } from "./api";

type EventStatus = "draft" | "published" | "canceled";
type EventRecord = {
  id: string;
  tenantId: string;
  locationId: string | null;
  title: string;
  description: string | null;
  startAt: string;
  endAt: string;
  timezone: string;
  heroImageUrl: string | null;
  featured: boolean;
  status: EventStatus;
  rsvpCapacity: number | null;
  createdAt: string;
  updatedAt: string;
};
type Location = { id: string; name: string; timezone?: string; active?: boolean };
type Draft = {
  title: string;
  description: string;
  startAt: string;
  endAt: string;
  timezone: string;
  locationId: string;
  heroImageUrl: string;
  rsvpCapacity: string;
  status: EventStatus;
};
const blankDraft = (timezone: string): Draft => ({
  title: "", description: "", startAt: "", endAt: "", timezone: timezone || "UTC",
  locationId: "", heroImageUrl: "", rsvpCapacity: "", status: "draft",
});
const statusLabel: Record<EventStatus, string> = { draft: "Draft", published: "Published", canceled: "Canceled" };

function localDateTime(iso: string, timezone: string) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
}

function displayDate(iso: string, timezone: string) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: timezone, weekday: "short", month: "short", day: "numeric",
      year: "numeric", hour: "numeric", minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

export function EventsPanel({ tenantId }: { tenantId: string | null }) {
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [tenantTimezone, setTenantTimezone] = useState("UTC");
  const [draft, setDraft] = useState<Draft>(blankDraft("UTC"));
  const [editing, setEditing] = useState<EventRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | EventStatus>("all");

  const load = useCallback(async () => {
    if (!tenantId) { setLoading(false); return; }
    setLoading(true);
    setError("");
    try {
      const [eventData, locationData] = await Promise.all([
        api<{ events: EventRecord[]; tenantTimezone: string }>("/api/admin/events"),
        api<{ locations: Location[] }>("/api/admin/locations"),
      ]);
      setEvents(eventData.events);
      setTenantTimezone(eventData.tenantTimezone || "UTC");
      setLocations(locationData.locations);
      setDraft((current) => current.title ? current : blankDraft(eventData.tenantTimezone || "UTC"));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => { void load(); }, [load]);

  const visibleEvents = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return events
      .filter((event) => filter === "all" || event.status === filter)
      .filter((event) => !normalized || `${event.title} ${event.description ?? ""}`.toLowerCase().includes(normalized))
      .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  }, [events, filter, query]);

  function startNew() {
    setEditing(null);
    setDraft(blankDraft(tenantTimezone));
    setError("");
    setSuccess("");
  }

  function startEdit(event: EventRecord) {
    setEditing(event);
    setDraft({
      title: event.title,
      description: event.description ?? "",
      startAt: localDateTime(event.startAt, event.timezone),
      endAt: localDateTime(event.endAt, event.timezone),
      timezone: event.timezone,
      locationId: event.locationId ?? "",
      heroImageUrl: event.heroImageUrl ?? "",
      rsvpCapacity: event.rsvpCapacity == null ? "" : String(event.rsvpCapacity),
      status: event.status,
    });
    setError("");
    setSuccess("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSuccess("");
    if (!tenantId) { setError("Select a tenant workspace before managing events."); return; }
    if (Date.parse(draft.endAt) <= Date.parse(draft.startAt)) {
      setError("End time must be after the start time.");
      return;
    }
    let timezoneValid = true;
    try { new Intl.DateTimeFormat(undefined, { timeZone: draft.timezone }).format(); } catch { timezoneValid = false; }
    if (!timezoneValid) { setError("Enter a valid IANA timezone, such as America/Chicago."); return; }
    const capacity = draft.rsvpCapacity.trim() === "" ? null : Number(draft.rsvpCapacity);
    if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1)) {
      setError("Capacity must be a whole number greater than zero, or left blank.");
      return;
    }
    if (draft.heroImageUrl.trim()) {
      try { const url = new URL(draft.heroImageUrl); if (!["http:", "https:"].includes(url.protocol)) throw new Error(); }
      catch { setError("Enter a valid http or https image URL, or leave it blank."); return; }
    }
    const payload = {
      title: draft.title.trim(),
      description: draft.description.trim() || null,
      startAt: draft.startAt,
      endAt: draft.endAt,
      timezone: draft.timezone.trim(),
      locationId: draft.locationId || null,
      heroImageUrl: draft.heroImageUrl.trim() || null,
      rsvpCapacity: capacity,
      status: draft.status,
    };
    setSaving(true);
    try {
      await api<{ event: EventRecord }>(editing ? `/api/admin/events/${editing.id}` : "/api/admin/events", {
        method: editing ? "PATCH" : "POST", body: JSON.stringify(payload),
      });
      setSuccess(editing ? "Event changes saved." : "Draft event created.");
      setEditing(null);
      setDraft(blankDraft(tenantTimezone));
      await load();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function addSamples() {
    if (!tenantId || saving) return;
    setSaving(true); setError(""); setSuccess("");
    try {
      const result=await api<{created:number}>("/api/admin/events/samples",{method:"POST",body:JSON.stringify({})});
      await load(); setSuccess(result.created ? "Sample events published for app preview. No notifications sent." : "Sample events are already installed.");
    } catch(cause) {setError(errorMessage(cause));} finally {setSaving(false);}
  }

  async function cancelEvent(event: EventRecord) {
    if (!window.confirm(`Cancel “${event.title}”? The record and its check-in history will be preserved.`)) return;
    setError("");
    setSuccess("");
    setSaving(true);
    try {
      await api<void>(`/api/admin/events/${event.id}`, { method: "DELETE" });
      setSuccess("Event canceled. Its record and attendance history are preserved.");
      if (editing?.id === event.id) { setEditing(null); setDraft(blankDraft(tenantTimezone)); }
      await load();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  const locationName = (id: string | null) => id ? locations.find((location) => location.id === id)?.name ?? "Location unavailable" : "All locations";

  return <div className="events-panel">
    {!tenantId ? <section className="card events-context" data-testid="status-events-no-tenant">
      <p className="eyebrow">TENANT CONTEXT REQUIRED</p><h2>Select a workspace to manage its events</h2>
      <p className="muted">Events are tenant-scoped. Choose a client from the All clients panel before viewing or changing event records.</p>
    </section> : <>
      <section className="card events-toolbar-card">
        <div className="events-toolbar">
          <div><p className="eyebrow">TENANT EVENTS</p><h2>Event calendar</h2><p className="muted">Drafts stay private. Only published events appear in member listings.</p></div>
          <button type="button" disabled={saving||loading} onClick={()=>void addSamples()}>Add sample events</button><button className="primary" onClick={startNew} data-testid="button-create-event"><Plus size={16}/> Create event</button>
        </div>
        <div className="events-filters">
          <label className="events-search"><span className="sr-only">Search events</span><Search size={16}/><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search event records" data-testid="input-search-events"/></label>
          <label className="events-status-filter">Status<select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} data-testid="select-event-status-filter">
            <option value="all">All statuses</option><option value="draft">Draft</option><option value="published">Published</option><option value="canceled">Canceled</option>
          </select></label>
          <button type="button" onClick={() => void load()} disabled={loading || saving} data-testid="button-refresh-events"><RotateCw size={15}/> Refresh</button>
        </div>
      </section>

      {(error || success) && <p className={error ? "error events-feedback" : "success events-feedback"} role={error ? "alert" : "status"} data-testid={error ? "status-events-error" : "status-events-success"}>{error || success}</p>}

      <div className="events-layout">
        <section className="card events-records" aria-label="Event records">
          <div className="events-list-heading"><div><p className="eyebrow">RECORDS</p><h2>{loading ? "Loading events" : `${visibleEvents.length} ${visibleEvents.length === 1 ? "event" : "events"}`}</h2></div>
            <span className="events-timezone" data-testid="text-events-timezone">{tenantTimezone}</span>
          </div>
          {loading ? <div className="events-skeleton" aria-label="Loading event records" data-testid="loading-events"><i/><i/><i/></div> :
            visibleEvents.length === 0 ? <div className="empty events-empty" data-testid="empty-events"><CalendarDays size={26}/><h3>{events.length ? "No matching events" : "No events yet"}</h3><p>{events.length ? "Adjust the search or status filter." : "Create a draft when the next gathering is ready to plan. Use Add sample events to preview the app with clearly labeled examples."}</p>{!events.length && <button className="primary" onClick={startNew} data-testid="button-create-first-event">Create first event</button>}</div> :
              <div className="events-list">{visibleEvents.map((record) => <article className={`event-record ${editing?.id === record.id ? "selected" : ""}`} key={record.id} data-testid={`card-event-${record.id}`}>
                <div className="event-record-main">{record.heroImageUrl&&<img src={record.heroImageUrl} alt="" style={{width:84,height:84,objectFit:"cover",borderRadius:8,flexShrink:0}}/>}<div className="event-date-rail"><CalendarDays size={17}/><span>{new Intl.DateTimeFormat(undefined, { timeZone: record.timezone, month: "short", day: "numeric" }).format(new Date(record.startAt))}</span></div>
                  <div className="event-record-copy"><div className="event-title-line"><h3 data-testid={`text-event-title-${record.id}`}>{record.title}</h3><span className={`pill event-status status-${record.status}`} data-testid={`status-event-${record.id}`}>{statusLabel[record.status]}</span></div>
                    <p><Clock3 size={14}/>{displayDate(record.startAt, record.timezone)} – {displayDate(record.endAt, record.timezone)}</p>
                    <p><MapPin size={14}/>{locationName(record.locationId)} <span className="event-dot">·</span> {record.timezone}</p>
                    {record.description && <small>{record.description}</small>}
                    <div className="event-meta">{record.featured && <span>Featured</span>}{record.rsvpCapacity !== null && <span>Capacity metadata · {record.rsvpCapacity}</span>}</div>
                  </div>
                </div>
                <div className="event-record-actions"><button onClick={() => startEdit(record)} disabled={saving} data-testid={`button-edit-event-${record.id}`}><Pencil size={15}/> Edit</button>
                  {record.status !== "canceled" && <button className="danger" onClick={() => void cancelEvent(record)} disabled={saving} data-testid={`button-cancel-event-${record.id}`}>Cancel event</button>}
                </div>
              </article>)}</div>}
        </section>

        <section className="card event-editor" aria-label={editing ? "Edit event" : "Create event"}>
          <div className="event-editor-heading"><div><p className="eyebrow">{editing ? "EVENT DETAILS" : "NEW RECORD"}</p><h2>{editing ? "Edit event" : "Create event"}</h2></div>
            {(editing || draft.title) && <button aria-label="Clear event form" onClick={startNew} disabled={saving} data-testid="button-clear-event-form"><X size={16}/></button>}
          </div>
          <form className="form-grid" onSubmit={save} data-testid="form-event">
            <label>Event title<input required maxLength={160} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="e.g. Sunday patio session" data-testid="input-event-title"/></label>
            <label>Description <span className="muted">(optional)</span><textarea rows={3} maxLength={2000} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} data-testid="input-event-description"/></label>
            <div className="two-col">
              <label>Starts<input type="datetime-local" required value={draft.startAt} onChange={(e) => setDraft({ ...draft, startAt: e.target.value })} data-testid="input-event-start"/></label>
              <label>Ends<input type="datetime-local" required value={draft.endAt} onChange={(e) => setDraft({ ...draft, endAt: e.target.value })} data-testid="input-event-end"/></label>
            </div>
            <label>Timezone (IANA)<input required value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })} placeholder="America/Chicago" data-testid="input-event-timezone"/><small className="muted">Times are entered in this timezone and saved as tenant-local event times.</small></label>
            <label>Location<select value={draft.locationId} onChange={(e) => setDraft({ ...draft, locationId: e.target.value })} data-testid="select-event-location"><option value="">All locations</option>{locations.map((location) => <option key={location.id} value={location.id}>{location.name}{location.timezone ? ` · ${location.timezone}` : ""}</option>)}</select></label>
            <label>Hero image URL <span className="muted">(optional)</span><input type="url" value={draft.heroImageUrl} onChange={(e) => setDraft({ ...draft, heroImageUrl: e.target.value })} placeholder="https://" data-testid="input-event-hero-image"/></label>
            <div className="two-col">
              <label>RSVP capacity <span className="muted">(metadata only)</span><input type="number" min="1" step="1" value={draft.rsvpCapacity} onChange={(e) => setDraft({ ...draft, rsvpCapacity: e.target.value })} placeholder="No capacity set" data-testid="input-event-capacity"/></label>
              <label>Visibility<select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as EventStatus })} data-testid="select-event-visibility"><option value="draft">Draft</option><option value="published">Published</option>{editing?.status === "canceled" && <option value="canceled">Canceled</option>}</select></label>
            </div>
            <p className="event-editor-note">Published events accept member RSVPs up to this capacity. RSVP does not record attendance. Send event notifications from Announcements.</p>
            <button className="primary" disabled={saving || loading} data-testid="button-save-event">{saving ? "Saving…" : editing ? "Save changes" : "Create draft event"}</button>
          </form>
        </section>
      </div>
    </>}
  </div>;
}
