/* v2 Content pages: Updates (the app's Updates tab, optionally sent as a notification) and Events.
   App content and Socials still use their existing pages inside the shell. */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Bell, CalendarDays, Megaphone, Plus } from "lucide-react";
import { api } from "../api";
import { BackLink, Badge, Button, Card, Chip, EmptyState, Field, LoadingRows, Message, Segmented, Select, TextArea, UploadButton, errorText } from "./index";
import "./content.css";

/* ---------------- Updates ---------------- */
type Post = { id: string; title: string; body: string; imageUrl: string | null; linkUrl: string | null; status: "draft" | "published"; publishedAt: string | null; createdAt: string };
type Campaign = { id: string; title: string; status: string; accepted: number; failed: number; createdAt: string };
type PushInfo = { recipients: number; campaigns: Campaign[] };

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
const httpsOk = (v: string) => { if (!v.trim()) return true; try { return new URL(v.trim()).protocol === "https:"; } catch { return false; } };
// A notification has to fit on a lock screen; the Updates tab itself takes longer posts.
const NOTIFY_TITLE = 80, NOTIFY_BODY = 240;

export function UpdatesPage({ role }: { role: string }) {
  const owner = role === "owner" || role === "platform_admin";
  const [posts, setPosts] = useState<Post[] | null>(null);
  const [push, setPush] = useState<PushInfo | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Post | "new" | null>(null);
  const [notice, setNotice] = useState("");
  const load = useCallback(async () => {
    setError("");
    try { setPosts((await api<{ posts: Post[] }>("/api/admin/posts")).posts); } catch (e) { setError(errorText(e)); }
    if (owner) api<PushInfo>("/api/admin/push").then(setPush).catch(() => setPush(null));
  }, [owner]);
  useEffect(() => { load(); }, [load]);

  if (error && !posts) return <Message>{error} <Button size="sm" onClick={load}>Try again</Button></Message>;
  if (!posts) return <LoadingRows label="Loading updates" />;
  if (editing) return <UpdateEditor post={editing === "new" ? null : editing} push={push} owner={owner} onDone={async (text) => { setEditing(null); setNotice(text ?? ""); await load(); }} />;

  return <div className="tv-content">
    <div className="tv-content__bar">
      <p className="tv-body-sm tv-muted">Updates show in the app’s Updates tab. {push ? (push.recipients === 1 ? "1 member has" : `${push.recipients} members have`) + " notifications on." : ""}</p>
      <Button variant="primary" size="sm" icon={<Plus size={16} aria-hidden />} onClick={() => { setNotice(""); setEditing("new"); }}>New update</Button>
    </div>
    {notice && <Message tone="ok">{notice}</Message>}
    <Card>
      {posts.length === 0
        ? <EmptyState icon={<Megaphone size={24} aria-hidden />} title="No updates yet" body="Post news, cold finds or Club announcements. They show in the app right away." action={<Button variant="primary" size="sm" onClick={() => setEditing("new")}>Write the first update</Button>} />
        : <ul className="tv-rows">{posts.map((p) => <li key={p.id}>
          <button type="button" className="tv-rowbtn" onClick={() => { setNotice(""); setEditing(p); }}>
            <span className="tv-rowbtn__main"><span className="tv-label">{p.title}</span><span className="tv-meta tv-faint tv-clamp">{p.body}</span></span>
            <span className="tv-rowbtn__end">{p.status === "published" ? <Badge tone="success">Published</Badge> : <Badge>Draft</Badge>}<span className="tv-meta tv-faint">{day(p.publishedAt ?? p.createdAt)}</span></span>
          </button>
        </li>)}</ul>}
    </Card>
    {push && push.campaigns.length > 0 && <Card title="Notifications sent">
      <ul className="tv-rows">{push.campaigns.slice(0, 8).map((c) => <li key={c.id} className="tv-rowstatic">
        <span className="tv-rowbtn__main"><span className="tv-label">{c.title}</span><span className="tv-meta tv-faint">{day(c.createdAt)}</span></span>
        <span className="tv-meta tv-muted">{c.status === "posted" ? "Posted only, no one had notifications on" : c.status === "uncertain" ? "Delivery uncertain" : `Sent to ${c.accepted} ${c.accepted === 1 ? "phone" : "phones"}${c.failed ? `, ${c.failed} failed` : ""}`}</span>
      </li>)}</ul>
    </Card>}
  </div>;
}

function UpdateEditor({ post, push, owner, onDone }: { post: Post | null; push: PushInfo | null; owner: boolean; onDone: (notice?: string) => void }) {
  const [v, setV] = useState({ title: post?.title ?? "", body: post?.body ?? "", linkUrl: post?.linkUrl ?? "", imageUrl: post?.imageUrl ?? "" });
  const [notify, setNotify] = useState(false);
  // Members choose which kinds of notifications they get in the app; this one only goes to people who kept this kind on.
  const [topic, setTopic] = useState<"updates" | "coldSpots" | "events" | "club">("updates");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const recipients = push?.recipients ?? 0;
  const canNotify = owner && !post && recipients > 0;
  const titleMax = notify ? NOTIFY_TITLE : 120, bodyMax = notify ? NOTIFY_BODY : 5000;

  const check = () => {
    if (!v.title.trim()) return "Add a title.";
    if (!v.body.trim()) return "Write the update.";
    if (v.title.trim().length > titleMax) return `Keep the title to ${titleMax} characters${notify ? " so it fits a notification" : ""}.`;
    if (v.body.trim().length > bodyMax) return `Keep the message to ${bodyMax} characters${notify ? " so it fits a notification" : ""}.`;
    if (!httpsOk(v.linkUrl)) return "Use a full link starting with https://, or leave it blank.";
    return "";
  };
  const save = async (status: "draft" | "published") => {
    const problem = check(); setError(problem); if (problem) return;
    if (status === "published" && notify && !confirming) { setConfirming(true); return; }
    setBusy(true);
    try {
      const body = { title: v.title.trim(), body: v.body.trim(), linkUrl: v.linkUrl.trim() || null, imageUrl: v.imageUrl || null };
      if (status === "published" && notify) {
        // Sending a notification also publishes the update (server side), so the link is added after.
        const sent = await api<{ message?: string; campaign: { status: string; accepted: number } }>("/api/admin/push", { method: "POST", body: JSON.stringify({ id: crypto.randomUUID(), title: body.title, body: body.body, topic, confirm: true }) });
        if (body.linkUrl || body.imageUrl) {
          const latest = (await api<{ posts: Post[] }>("/api/admin/posts")).posts.find((p) => p.title === body.title && p.status === "published");
          if (latest) await api(`/api/admin/posts/${latest.id}`, { method: "PATCH", body: JSON.stringify({ linkUrl: body.linkUrl, imageUrl: body.imageUrl }) });
        }
        onDone(sent.campaign.status === "posted" ? "Published. No one had notifications on, so no alert went out." : `Published and sent to ${sent.campaign.accepted} ${sent.campaign.accepted === 1 ? "phone" : "phones"}.`);
      } else if (post) {
        await api(`/api/admin/posts/${post.id}`, { method: "PATCH", body: JSON.stringify({ ...body, status }) });
        onDone(status === "published" ? "Update saved. It shows in the app." : "Saved as a draft. It's hidden from the app.");
      } else {
        await api("/api/admin/posts", { method: "POST", body: JSON.stringify({ ...body, status }) });
        onDone(status === "published" ? "Published. It shows in the app’s Updates tab." : "Draft saved. Only you can see it.");
      }
    } catch (e) { setError(errorText(e)); setConfirming(false); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!post || !window.confirm(`Delete “${post.title}”? It disappears from the app and can’t be restored.`)) return;
    setBusy(true);
    try { await api(`/api/admin/posts/${post.id}`, { method: "DELETE" }); onDone("Update deleted."); } catch (e) { setError(errorText(e)); setBusy(false); }
  };

  return <div className="tv-content">
    <BackLink label="All updates" onClick={() => onDone()} />
    <div className="tv-editor">
      <Card title={post ? "Edit update" : "New update"}>
        <form className="tv-form" onSubmit={(e: FormEvent) => { e.preventDefault(); save("published"); }}>
          <Field label="Title" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} maxLength={titleMax} help={`${v.title.trim().length}/${titleMax}`} autoFocus />
          <TextArea label="Message" value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} rows={6} maxLength={bodyMax} help={`${v.body.trim().length}/${bodyMax}`} />
          <div className="tv-field"><span className="tv-field__label">Photo (optional)</span>
            {v.imageUrl ? <div className="tv-media-pick"><img src={v.imageUrl} alt="" /><span className="tv-form__actions tv-form__actions--start"><UploadButton accept="image" label="Replace photo" onUploaded={(m) => setV({ ...v, imageUrl: m.url })} disabled={busy} /><Button size="sm" variant="ghost" onClick={() => setV({ ...v, imageUrl: "" })}>Remove</Button></span></div>
              : <UploadButton accept="image" label="Add photo" onUploaded={(m) => setV({ ...v, imageUrl: m.url })} disabled={busy} />}
            <span className="tv-field__help">Shows at the top of the update in the app. JPEG or PNG, up to 10 MB.</span></div>
          <Field label="Link (optional)" value={v.linkUrl} onChange={(e) => setV({ ...v, linkUrl: e.target.value })} placeholder="https://" help="Adds a Learn more button, for tickets, a menu or an article." inputMode="url" />
          {!post && owner && <label className={`tv-check${canNotify ? "" : " tv-check--off"}`}>
            <input type="checkbox" className="tv-check__box" checked={notify} disabled={!canNotify} onChange={(e) => { setNotify(e.target.checked); setConfirming(false); }} />
            <span><span className="tv-label"><Bell size={14} aria-hidden /> Also send as a notification</span><span className="tv-meta tv-faint">{recipients > 0 ? `Goes to ${recipients} ${recipients === 1 ? "member" : "members"} with notifications on. Title up to ${NOTIFY_TITLE}, message up to ${NOTIFY_BODY} characters.` : "No members have turned on notifications yet. The update still shows in the app."}</span></span>
          </label>}
          {notify && <Select label="Notification type" value={topic} onChange={(e) => { setTopic(e.target.value as typeof topic); setConfirming(false); }} help="Members can turn each type off in the app. Only members who kept this type on get the alert; everyone still sees the update.">
            <option value="updates">Inspector updates</option>
            <option value="coldSpots">New cold spots</option>
            <option value="events">Events</option>
            <option value="club">Cold Beer Club</option>
          </Select>}
          {error && <Message>{error}</Message>}
          {confirming && <div className="tv-confirm" role="alertdialog" aria-label="Confirm notification">
            <p className="tv-body-sm">This sends a notification now to members with notifications on who kept this type on (up to {recipients} {recipients === 1 ? "member" : "members"}). It can’t be unsent.</p>
            <div className="tv-form__actions"><Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button><Button size="sm" variant="primary" disabled={busy} onClick={() => save("published")}>{busy ? "Sending…" : "Send now"}</Button></div>
          </div>}
          {!confirming && <div className="tv-form__actions tv-form__actions--split">
            {post ? <Button variant="danger" size="sm" disabled={busy} onClick={remove}>Delete</Button> : <span />}
            <span className="tv-form__actions">
              {!notify && <Button size="sm" disabled={busy} onClick={() => save("draft")}>{post?.status === "published" ? "Unpublish" : "Save draft"}</Button>}
              <Button variant="primary" size="sm" type="submit" disabled={busy}>{busy ? "Saving…" : notify ? `Publish and notify` : post?.status === "published" ? "Save changes" : "Publish"}</Button>
            </span>
          </div>}
        </form>
      </Card>
      <aside className="tv-preview-card" aria-label="How it looks in the app">
        <span className="tv-meta tv-faint">In the app</span>
        <div className="tv-appcard">{v.imageUrl && <img className="tv-appcard__img" src={v.imageUrl} alt="" />}<span className="tv-meta">Just now</span><strong>{v.title.trim() || "Your title"}</strong><p>{v.body.trim() || "Your message shows here."}</p>{v.linkUrl.trim() && <span className="tv-appcard__btn">Learn more</span>}</div>
        {notify && <><span className="tv-meta tv-faint">On the lock screen</span><div className="tv-notif"><strong>{v.title.trim().slice(0, NOTIFY_TITLE) || "Your title"}</strong><span>{v.body.trim().slice(0, 110) || "Your message"}{v.body.trim().length > 110 ? "…" : ""}</span></div></>}
      </aside>
    </div>
  </div>;
}

/* ---------------- Events ---------------- */
type EventStatus = "draft" | "published" | "canceled";
type EventRow = { id: string; title: string; description: string | null; startAt: string; endAt: string; timezone: string; locationId: string | null; heroImageUrl: string | null; status: EventStatus; rsvpCapacity: number | null };
type Loc = { id: string; name: string; timezone?: string; active?: boolean };
const ZONES = [["America/Los_Angeles", "Pacific"], ["America/Denver", "Mountain"], ["America/Phoenix", "Arizona"], ["America/Chicago", "Central"], ["America/New_York", "Eastern"], ["Pacific/Honolulu", "Hawaii"]];
function toLocal(iso: string, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
const eventWhen = (e: EventRow) => { try { return new Intl.DateTimeFormat("en-US", { timeZone: e.timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(e.startAt)); } catch { return new Date(e.startAt).toLocaleString(); } };
const monthDay = (e: EventRow) => { const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: e.timezone, ...o }).format(new Date(e.startAt)); return [f({ month: "short" }).toUpperCase(), f({ day: "numeric" })]; };

export function EventsPage() {
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [locs, setLocs] = useState<Loc[]>([]);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"upcoming" | "drafts" | "past">("upcoming");
  const [editing, setEditing] = useState<EventRow | "new" | null>(null);
  const [notice, setNotice] = useState("");
  const load = useCallback(async () => {
    setError("");
    try { setEvents((await api<{ events: EventRow[] }>("/api/admin/events")).events); } catch (e) { setError(errorText(e)); }
    api<{ locations: Loc[] }>("/api/admin/locations").then((d) => setLocs(d.locations.filter((l) => l.active !== false))).catch(() => setLocs([]));
  }, []);
  useEffect(() => { load(); }, [load]);
  const groups = useMemo(() => {
    const now = Date.now(), all = events ?? [];
    return {
      upcoming: all.filter((e) => e.status === "published" && Date.parse(e.endAt) >= now).sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt)),
      drafts: all.filter((e) => e.status !== "published" && Date.parse(e.endAt) >= now).sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt)),
      past: all.filter((e) => Date.parse(e.endAt) < now).sort((a, b) => Date.parse(b.startAt) - Date.parse(a.startAt)),
    };
  }, [events]);

  if (error && !events) return <Message>{error} <Button size="sm" onClick={load}>Try again</Button></Message>;
  if (!events) return <LoadingRows label="Loading events" />;
  if (editing) return <EventEditor event={editing === "new" ? null : editing} locs={locs} onDone={async (text) => { setEditing(null); setNotice(text ?? ""); await load(); }} />;
  const shown = groups[filter];
  const locName = (id: string | null) => locs.find((l) => l.id === id)?.name;

  return <div className="tv-content">
    <div className="tv-content__bar">
      <div className="tv-chips" role="group" aria-label="Filter events">
        <Chip selected={filter === "upcoming"} count={groups.upcoming.length} onClick={() => setFilter("upcoming")}>Upcoming</Chip>
        <Chip selected={filter === "drafts"} count={groups.drafts.length} onClick={() => setFilter("drafts")}>Drafts and canceled</Chip>
        <Chip selected={filter === "past"} count={groups.past.length} onClick={() => setFilter("past")}>Past</Chip>
      </div>
      <Button variant="primary" size="sm" icon={<Plus size={16} aria-hidden />} onClick={() => { setNotice(""); setEditing("new"); }}>New event</Button>
    </div>
    {notice && <Message tone="ok">{notice}</Message>}
    <Card>
      {shown.length === 0
        ? <EmptyState icon={<CalendarDays size={24} aria-hidden />} title={filter === "upcoming" ? "No upcoming events" : filter === "drafts" ? "No drafts" : "No past events"} body={filter === "upcoming" ? "Published events show in the app’s Events tab, soonest first." : undefined} action={filter !== "past" ? <Button size="sm" onClick={() => setEditing("new")}>Create an event</Button> : undefined} />
        : <ul className="tv-rows">{shown.map((e) => { const [m, d] = monthDay(e); return <li key={e.id}>
          <button type="button" className="tv-rowbtn" onClick={() => { setNotice(""); setEditing(e); }}>
            <span className="tv-datebox" aria-hidden><span>{m}</span><strong>{d}</strong></span>
            <span className="tv-rowbtn__main"><span className="tv-label">{e.title}</span><span className="tv-meta tv-faint">{eventWhen(e)}{locName(e.locationId) ? ` · ${locName(e.locationId)}` : ""}</span></span>
            <span className="tv-rowbtn__end">{e.status === "published" ? <Badge tone="success">Published</Badge> : e.status === "canceled" ? <Badge tone="danger">Canceled</Badge> : <Badge>Draft</Badge>}</span>
          </button>
        </li>; })}</ul>}
    </Card>
  </div>;
}

function EventEditor({ event, locs, onDone }: { event: EventRow | null; locs: Loc[]; onDone: (notice?: string) => void }) {
  const tz0 = event?.timezone ?? "America/Los_Angeles";
  const [v, setV] = useState({
    title: event?.title ?? "", description: event?.description ?? "",
    startAt: event ? toLocal(event.startAt, tz0) : "", endAt: event ? toLocal(event.endAt, tz0) : "",
    timezone: tz0, locationId: event?.locationId ?? "", heroImageUrl: event?.heroImageUrl ?? "",
    status: (event?.status ?? "draft") as EventStatus, rsvpCapacity: event?.rsvpCapacity ? String(event.rsvpCapacity) : "",
  });
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const save = async (e: FormEvent) => {
    e.preventDefault(); setError("");
    if (!v.title.trim()) return setError("Add an event name.");
    if (!v.startAt || !v.endAt) return setError("Add a start and an end time.");
    if (v.endAt <= v.startAt) return setError("The end time has to be after the start.");
    if (v.heroImageUrl.trim() && !httpsOk(v.heroImageUrl)) return setError("Use an image link starting with https://, or leave it blank.");
    const cap = v.rsvpCapacity.trim() ? Number(v.rsvpCapacity) : null;
    if (cap !== null && (!Number.isInteger(cap) || cap < 1)) return setError("Capacity has to be a whole number, or leave it blank.");
    setBusy(true);
    try {
      await api(event ? `/api/admin/events/${event.id}` : "/api/admin/events", { method: event ? "PATCH" : "POST", body: JSON.stringify({
        title: v.title.trim(), description: v.description.trim() || null, startAt: v.startAt, endAt: v.endAt, timezone: v.timezone,
        locationId: v.locationId || null, heroImageUrl: v.heroImageUrl.trim() || null, rsvpCapacity: cap, status: v.status }) });
      onDone(v.status === "published" ? "Saved. It shows in the app’s Events tab." : v.status === "canceled" ? "Saved as canceled. It's hidden from the app." : "Saved as a draft. It's hidden from the app.");
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!event || !window.confirm(`Delete “${event.title}”? It can’t be restored. To keep a record, set it to Canceled instead.`)) return;
    setBusy(true);
    try { await api(`/api/admin/events/${event.id}`, { method: "DELETE" }); onDone("Event deleted."); } catch (err) { setError(errorText(err)); setBusy(false); }
  };
  return <div className="tv-content">
    <BackLink label="All events" onClick={() => onDone()} />
    <Card title={event ? "Edit event" : "New event"}>
      <form className="tv-form" onSubmit={save}>
        <Field label="Event name" value={v.title} onChange={set("title")} maxLength={200} autoFocus />
        <TextArea label="Details (optional)" value={v.description} onChange={set("description")} rows={4} maxLength={10000} help="What's happening, who it's for, anything to bring." />
        <div className="tv-form__row">
          <Field label="Starts" type="datetime-local" value={v.startAt} onChange={(e) => setV({ ...v, startAt: e.target.value, endAt: v.endAt && v.endAt > e.target.value ? v.endAt : e.target.value ? addHours(e.target.value, 2) : "" })} />
          <Field label="Ends" type="datetime-local" value={v.endAt} min={v.startAt || undefined} onChange={set("endAt")} />
          <label className="tv-field"><span className="tv-field__label">Time zone</span><select className="tv-field__control tv-select" value={v.timezone} onChange={set("timezone")}>{ZONES.map(([z, l]) => <option key={z} value={z}>{l}</option>)}{!ZONES.some(([z]) => z === v.timezone) && <option value={v.timezone}>{v.timezone}</option>}</select></label>
        </div>
        <div className="tv-form__row">
          {locs.length > 0 && <label className="tv-field"><span className="tv-field__label">Location (optional)</span><select className="tv-field__control tv-select" value={v.locationId} onChange={set("locationId")}><option value="">No location</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
          <Field label="Capacity (optional)" type="number" min={1} value={v.rsvpCapacity} onChange={set("rsvpCapacity")} help="Leave blank for no limit." />
        </div>
        <div className="tv-field"><span className="tv-field__label">Photo (optional)</span>
          {v.heroImageUrl ? <div className="tv-media-pick tv-media-pick--wide"><img src={v.heroImageUrl} alt="" /><span className="tv-form__actions tv-form__actions--start"><UploadButton accept="image" label="Replace photo" onUploaded={(m) => setV({ ...v, heroImageUrl: m.url })} disabled={busy} /><Button size="sm" variant="ghost" onClick={() => setV({ ...v, heroImageUrl: "" })}>Remove</Button></span></div>
            : <UploadButton accept="image" label="Add photo" onUploaded={(m) => setV({ ...v, heroImageUrl: m.url })} disabled={busy} />}
          <span className="tv-field__help">A wide photo works best. JPEG or PNG, up to 10 MB.</span></div>
        <div className="tv-field"><span className="tv-field__label">Visibility</span><Segmented label="Visibility" value={v.status} onChange={(status) => setV({ ...v, status })} options={[{ value: "draft", label: "Draft" }, { value: "published", label: "Published" }, { value: "canceled", label: "Canceled" }]} /><span className="tv-field__help">Only published events show in the app.</span></div>
        {error && <Message>{error}</Message>}
        <div className="tv-form__actions tv-form__actions--split">
          {event ? <Button variant="danger" size="sm" disabled={busy} onClick={remove}>Delete</Button> : <span />}
          <Button variant="primary" size="sm" type="submit" disabled={busy}>{busy ? "Saving…" : event ? "Save changes" : "Create event"}</Button>
        </div>
      </form>
    </Card>
    {event && <Rsvps eventId={event.id} />}
  </div>;
}
type Rsvp = { memberId: string; name: string; email: string | null; phone: string | null; status: "going"; createdAt: string };
const fmtPhone = (p: string | null) => { const d = (p ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p ?? ""; };
/** Who said they're going. Rows only exist while someone is attending. */
function Rsvps({ eventId }: { eventId: string }) {
  const [data, setData] = useState<{ rsvps: Rsvp[]; counts: { going: number; capacity: number | null } } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api<{ rsvps: Rsvp[]; counts: { going: number; capacity: number | null } }>(`/api/admin/events/${eventId}/rsvps`).then(setData).catch((e) => setError(errorText(e))); }, [eventId]);
  const head = data ? `${data.counts.going} going${data.counts.capacity ? ` of ${data.counts.capacity}` : ""}` : undefined;
  return <Card title="Who's going" action={head && <span className="tv-meta tv-faint">{head}</span>}>
    {error ? <div className="tv-pad"><Message>{error}</Message></div>
      : !data ? <div className="tv-pad"><LoadingRows label="Loading RSVPs" rows={2} /></div>
      : data.rsvps.length === 0 ? <EmptyState title="No RSVPs yet" body="Members who tap Going in the app show up here." />
      : <ul className="tv-rows">{data.rsvps.map((r) => <li key={r.memberId} className="tv-rowstatic">
          <span className="tv-avatar" aria-hidden>{(r.name.trim()[0] ?? "?").toUpperCase()}</span>
          <span className="tv-rowbtn__main"><span className="tv-label">{r.name.trim() || "No name yet"}</span><span className="tv-meta tv-faint">{[fmtPhone(r.phone), r.email].filter(Boolean).join(" · ") || "No contact details"}</span></span>
          <span className="tv-meta tv-faint">{new Date(r.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
        </li>)}</ul>}
  </Card>;
}
function addHours(local: string, h: number) {
  const d = new Date(local); d.setHours(d.getHours() + h);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
