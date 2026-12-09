/* v2 Members: everyone who signed up (in the app by text code, or by email), searchable, with a page per
   member: contact details, visits and value, redemptions, and the owner's actions. */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Search, Users } from "lucide-react";
import { api } from "../api";
import { BackLink, Badge, Button, Card, DataTable, EmptyState, Field, LoadingRows, Message, Money, StatTile, errorText, type Column } from "./index";
import { usePhone } from "./coldbeer-data";
import "./content.css";

type Member = { id: string; name: string; email: string | null; phone: string | null; phoneVerifiedAt?: string | null; status: string; memberSince: string | null; createdAt: string; marketing?: { zip: string | null; emailOptIn: boolean; smsOptIn: boolean; clubEarlyAccess?: boolean } };
type Profile = {
  member: { id: string; name: string; email: string | null; phone: string | null; status: string; member_since: string | null; created_at: string; lifetime_value_cents: number; visit_count: number; last_seen: string | null; average_days_between_visits: number | null; preferred_location: string | null };
  redemptions: Array<{ id: string; redeemed_at: string; benefit_key: string; quantity: number; source: string | null; note: string | null; location_name: string }>;
};

const displayName = (m: { name: string }) => (m.name.trim() ? m.name : "No name yet");
const fmtPhone = (p: string | null) => { const d = (p ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p ?? ""; };
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");

export function MembersPage({ role, club, benefits, marketing = false }: { role: string; club: boolean; benefits: boolean; marketing?: boolean }) {
  const [rows, setRows] = useState<Member[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const phone = usePhone();
  const load = useCallback(async (q = "") => {
    setError("");
    try { setRows((await api<{ members: Member[] }>(`/api/admin/members${q ? `?q=${encodeURIComponent(q)}` : ""}`)).members); } catch (e) { setError(errorText(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // Search on the server (it covers name, email and phone) after a short pause in typing.
  useEffect(() => { const t = setTimeout(() => { if (rows) load(query.trim()); }, 300); return () => clearTimeout(t); }, [query]);
  const sorted = useMemo(() => [...(rows ?? [])].sort((a, b) => Date.parse(b.memberSince ?? b.createdAt) - Date.parse(a.memberSince ?? a.createdAt)), [rows]);

  if (open) return <MemberDetail id={open} role={role} benefits={benefits && !club} onBack={async (text) => { setOpen(null); setNotice(text ?? ""); await load(query.trim()); }} />;
  if (error && !rows) return <Message>{error} <Button size="sm" onClick={() => load()}>Try again</Button></Message>;
  if (!rows) return <LoadingRows label="Loading members" />;

  const columns: Array<Column<Member>> = [
    { key: "name", label: "Name", primary: true, render: (m) => <span className={m.name.trim() ? undefined : "tv-faint"}>{displayName(m)}</span> },
    { key: "phone", label: "Phone", width: 170, render: (m) => fmtPhone(m.phone) || <span className="tv-faint">—</span> },
    { key: "email", label: "Email", width: "28%", render: (m) => m.email || <span className="tv-faint">—</span> },
    ...(marketing ? [
      { key: "zip", label: "ZIP", width: 80, render: (m: Member) => m.marketing?.zip || <span className="tv-faint">—</span> },
      { key: "club", label: "Club list", width: 110, render: (m: Member) => m.marketing?.clubEarlyAccess ? <Badge tone="success">Early access</Badge> : <span className="tv-faint">—</span> },
      { key: "offers", label: "Offers", width: 150, render: (m: Member) => m.marketing?.emailOptIn || m.marketing?.smsOptIn
        ? <span style={{ display: "inline-flex", gap: 6 }}>{m.marketing.emailOptIn && <Badge tone="success">Email</Badge>}{m.marketing.smsOptIn && <Badge tone="success">Text</Badge>}</span>
        : <span className="tv-faint">None</span> },
    ] as Array<Column<Member>> : []),
    { key: "since", label: "Joined", width: 130, render: (m) => day(m.memberSince ?? m.createdAt) },
    { key: "status", label: "Status", width: 110, render: (m) => (m.status === "active" ? <Badge tone="success">Active</Badge> : <Badge>{m.status[0].toUpperCase() + m.status.slice(1)}</Badge>) },
  ];
  return <div className="tv-content">
    <div className="tv-content__bar">
      <label className="tv-search-field"><Search size={16} aria-hidden /><input className="tv-search-field__input" type="search" placeholder="Search name, email or phone" aria-label="Search members" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      {marketing && <a className="tv-btn tv-btn--secondary tv-btn--sm" style={{ textDecoration: "none" }} href="/api/admin/marketing/members.csv" download>Export marketing list</a>}
      <span className="tv-meta tv-faint">{rows.length === 100 ? "Showing the first 100. Search to narrow it down." : `${rows.length} ${rows.length === 1 ? "member" : "members"}`}</span>
    </div>
    {notice && <Message tone="ok">{notice}</Message>}
    <Card>
      {sorted.length === 0
        ? <EmptyState icon={<Users size={24} aria-hidden />} title={query ? "No members match" : "No members yet"} body={query ? `Nothing matches “${query}”.` : "People who sign up in the app with their phone number show up here."} />
        : phone
          ? <ul className="tv-rows">{sorted.map((m) => <li key={m.id}><button type="button" className="tv-rowbtn" onClick={() => setOpen(m.id)}>
              <span className="tv-avatar" aria-hidden>{(m.name.trim()[0] ?? "?").toUpperCase()}</span>
              <span className="tv-rowbtn__main"><span className={`tv-label${m.name.trim() ? "" : " tv-faint"}`}>{displayName(m)}</span><span className="tv-meta tv-faint">{fmtPhone(m.phone) || m.email || "No contact details"}</span></span>
              <span className="tv-rowbtn__end"><span className="tv-meta tv-faint">{day(m.memberSince ?? m.createdAt)}</span></span>
            </button></li>)}</ul>
          : <DataTable columns={columns} rows={sorted} rowKey={(m) => m.id} onRowClick={(m) => setOpen(m.id)} />}
    </Card>
    {(role === "manager" || role === "owner" || role === "platform_admin") && <AppReviewCard />}
  </div>;
}

/* App Store and Google Play reviewers can't receive a sign-in text, so they get their own login. The
   password is shown once, right after it's made; making a new one replaces the old one. */
type ReviewLogin = { username: string; expiresAt: string; active?: boolean; password?: string };
function AppReviewCard() {
  const [login, setLogin] = useState<ReviewLogin | null | undefined>(undefined);
  const [fresh, setFresh] = useState<ReviewLogin | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { api<{ login: ReviewLogin | null }>("/api/admin/app-review-login").then((r) => setLogin(r.login)).catch((e) => setError(errorText(e))); }, []);
  async function issue() {
    if (login && !window.confirm("Make a new password? The old one stops working right away.")) return;
    setBusy(true); setError("");
    try { const r = await api<{ login: ReviewLogin }>("/api/admin/app-review-login", { method: "POST" }); setFresh(r.login); setLogin(r.login); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return <Card>
    <div style={{ display: "grid", gap: 12, padding: 20 }}>
      <div style={{ display: "grid", gap: 4 }}>
        <span className="tv-label">App Store review login</span>
        <span className="tv-meta tv-faint">Apple and Google reviewers can't get a sign-in text. Give them this login in the review notes. In the app they tap “App Store review sign-in” under the sign-in button. It isn't counted in your marketing list.</span>
      </div>
      {error && <Message>{error}</Message>}
      {login === undefined && !error ? <span className="tv-meta tv-faint">Loading…</span>
        : fresh ? <div style={{ display: "grid", gap: 6 }}>
            <span className="tv-meta">Username: <code>{fresh.username}</code></span>
            <span className="tv-meta">Password: <code>{fresh.password}</code></span>
            <span className="tv-meta tv-faint">Copy these now. The password won't be shown again. Works until {day(fresh.expiresAt)}.</span>
          </div>
        : login ? <span className="tv-meta">Username <code>{login.username}</code> · {login.active ? `works until ${day(login.expiresAt)}` : "expired"}</span>
        : <span className="tv-meta tv-faint">No review login yet.</span>}
      <div><Button size="sm" variant="secondary" disabled={busy || login === undefined} onClick={issue}>{busy ? "Making…" : login ? "Make a new password" : "Make review login"}</Button></div>
    </div>
  </Card>;
}

function MemberDetail({ id, role, benefits, onBack }: { id: string; role: string; benefits: boolean; onBack: (notice?: string) => void }) {
  const [p, setP] = useState<Profile | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [adj, setAdj] = useState({ benefitKey: "", delta: "1", reason: "" });
  const load = useCallback(() => api<Profile>(`/api/admin/members/${id}`).then(setP).catch((e) => setError(errorText(e))), [id]);
  useEffect(() => { load(); }, [load]);
  if (error && !p) return <div className="tv-content"><BackLink label="All members" onClick={() => onBack()} /><Message>{error}</Message></div>;
  if (!p) return <div className="tv-content"><BackLink label="All members" onClick={() => onBack()} /><LoadingRows label="Loading member" /></div>;
  const m = p.member;
  const owner = role === "owner" || role === "platform_admin";

  const deactivate = async () => {
    if (!window.confirm(`Deactivate ${displayName(m)}? They stay on file but are no longer an active member.`)) return;
    setBusy(true); setMsg(null);
    try { await api(`/api/admin/members/${m.id}/deactivate`, { method: "POST" }); await load(); setMsg({ ok: true, text: "Member deactivated." }); } catch (e) { setMsg({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };
  const remove = async () => {
    const typed = window.prompt(`Permanently delete ${displayName(m)} (${fmtPhone(m.phone) || m.email || "no contact details"}) and their Tenvo history? This doesn't cancel a Stripe subscription, so billing may continue. Type DELETE to confirm.`);
    if (typed !== "DELETE") return;
    setBusy(true); setMsg(null);
    try { await api(`/api/admin/members/${m.id}`, { method: "DELETE" }); onBack("Member deleted."); } catch (e) { setMsg({ ok: false, text: errorText(e) }); setBusy(false); }
  };
  const adjust = async (e: FormEvent) => {
    e.preventDefault(); setMsg(null);
    const delta = Number(adj.delta);
    if (!adj.benefitKey.trim() || !Number.isInteger(delta) || delta === 0 || adj.reason.trim().length < 3) { setMsg({ ok: false, text: "Enter the benefit, a whole number other than 0, and a short reason." }); return; }
    setBusy(true);
    try { await api(`/api/admin/members/${m.id}/balance-adjustments`, { method: "POST", body: JSON.stringify({ benefitKey: adj.benefitKey.trim(), delta, reason: adj.reason.trim() }) }); setAdj({ benefitKey: "", delta: "1", reason: "" }); setMsg({ ok: true, text: "Adjustment recorded, with your reason in the audit log." }); } catch (er) { setMsg({ ok: false, text: errorText(er) }); } finally { setBusy(false); }
  };

  return <div className="tv-content">
    <BackLink label="All members" onClick={() => onBack()} />
    <div className="tv-bar-detail__head">
      <div><h2 className="tv-heading">{displayName(m)}</h2><p className="tv-body-sm tv-muted">{[fmtPhone(m.phone), m.email].filter(Boolean).join(" · ") || "No contact details"}</p></div>
      {m.status === "active" ? <Badge tone="success">Active</Badge> : <Badge>{m.status[0].toUpperCase() + m.status.slice(1)}</Badge>}
    </div>
    {msg && <Message tone={msg.ok ? "ok" : "error"}>{msg.text}</Message>}
    <div className="tv-today__stats">
      <StatTile label="Joined" value={day(m.member_since ?? m.created_at)} />
      <StatTile label="Visits" value={m.visit_count} note={m.last_seen ? `Last seen ${day(m.last_seen)}` : "No visits yet"} />
      <StatTile label="Lifetime value" value={<Money cents={m.lifetime_value_cents} large />} />
      <StatTile label="Usual spot" value={m.preferred_location ?? "—"} note={m.average_days_between_visits ? `Every ${m.average_days_between_visits} days on average` : undefined} />
    </div>
    <Card title="Redemptions">
      {p.redemptions.length === 0 ? <EmptyState title="No redemptions yet" body="Benefits staff redeem for this member show here." />
        : <ul className="tv-rows">{p.redemptions.map((r) => <li key={r.id} className="tv-rowstatic"><span className="tv-rowbtn__main"><span className="tv-label">{r.benefit_key} × {r.quantity}</span><span className="tv-meta tv-faint">{r.location_name}{r.note ? ` · ${r.note}` : ""}</span></span><span className="tv-meta tv-faint">{day(r.redeemed_at)}</span></li>)}</ul>}
    </Card>
    {benefits && <Card title="Adjust a benefit balance">
      <form className="tv-form tv-form--grid" onSubmit={adjust}>
        <Field label="Benefit" value={adj.benefitKey} onChange={(e) => setAdj({ ...adj, benefitKey: e.target.value })} help="The benefit's key, as set up in Memberships." />
        <Field label="Amount" type="number" value={adj.delta} onChange={(e) => setAdj({ ...adj, delta: e.target.value })} help="Negative to take away." />
        <Field label="Reason" value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} help="Saved in the audit log." />
        <div className="tv-form__actions"><Button variant="primary" size="sm" type="submit" disabled={busy}>Record adjustment</Button></div>
      </form>
    </Card>}
    <Card title="Manage">
      <div className="tv-manage">
        {m.status === "active" && <div><span><span className="tv-label">Deactivate</span><span className="tv-meta tv-faint">Keeps their history. They're no longer an active member.</span></span><Button size="sm" disabled={busy} onClick={deactivate}>Deactivate</Button></div>}
        {owner && <div><span><span className="tv-label">Delete permanently</span><span className="tv-meta tv-faint">Removes the member and their history. Can’t be undone.</span></span><Button size="sm" variant="danger" disabled={busy} onClick={remove}>Delete</Button></div>}
      </div>
    </Card>
  </div>;
}
