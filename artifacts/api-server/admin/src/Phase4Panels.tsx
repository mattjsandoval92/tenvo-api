import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";

type AnyRow = Record<string, any>;

function Notice({ error, success }: { error?: string; success?: string }) {
  return <>{error && <p className="error" role="alert">{error}</p>}{success && <p className="success">{success}</p>}</>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label>{label}{children}</label>;
}

export function MembersPanel({ role = "staff", club = false, points = false }: { role?: string; club?: boolean; points?: boolean }) {
  const [tab, setTab] = useState<"directory" | "points">("directory");
  const [query, setQuery] = useState("");

  const [rows, setRows] = useState<AnyRow[]>([]);
  const [profile, setProfile] = useState<AnyRow>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [adjustment, setAdjustment] = useState({ benefitKey: "", delta: 1, reason: "" });

  async function search() {
    setError("");
    try {
      const payload = await api<{ members: AnyRow[] }>(`/api/admin/members?q=${encodeURIComponent(query)}`);
      setRows(payload.members);
    } catch (cause) { setError((cause as Error).message); }
  }

  async function select(id: string) {
    setError("");
    try { setProfile(await api(`/api/admin/members/${id}`)); }
    catch (cause) { setError((cause as Error).message); }
  }

  useEffect(() => {
    search();
  }, []);

  async function adjust(event: FormEvent) {
    event.preventDefault();
    if (!profile) return;
    try {
      await api(`/api/admin/members/${profile.member.id}/balance-adjustments`, {
        method: "POST",
        body: JSON.stringify(adjustment),
      });
      setMessage("Balance adjusted and the reason was recorded in the audit log.");
      setAdjustment({ benefitKey: "", delta: 1, reason: "" });
    } catch (cause) { setError((cause as Error).message); }
  }

  async function deactivate() {
    if (!profile || !confirm("Deactivate this member? They will no longer be active.")) return;
    try {
      await api(`/api/admin/members/${profile.member.id}/deactivate`, { method: "POST" });
      setMessage("Member deactivated.");
      await select(profile.member.id);
      await search();
    } catch (cause) { setError((cause as Error).message); }
  }

  async function deleteMember() {
    if (!profile || deleting) return;
    const member = profile.member;
    const confirmation = window.prompt(
      `Permanently delete ${member.name} (${member.phone || member.email || "no contact details"}) and linked Tenvo history? This does not cancel Stripe subscriptions, so billing may continue. The staff audit trail is retained. Type DELETE to continue.`,
    );
    if (confirmation !== "DELETE") return;

    setDeleting(true);
    setError("");
    try {
      await api(`/api/admin/members/${member.id}`, { method: "DELETE" });
      setProfile(undefined);
      setMessage("Member deleted. You can now try creating the replacement profile.");
      await search();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setDeleting(false);
    }
  }

  return <div>
    {role !== "staff" && !club && points && (
      <div className="filters">
        <div className="segment-control" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <button className={tab === "directory" ? "selected" : ""} onClick={() => setTab("directory")}>Directory</button>
          <button className={tab === "points" ? "selected" : ""} onClick={() => setTab("points")}>Purchase Points</button>
        </div>
      </div>
    )}
    {tab === "directory" || club || !points ? (
    <div className="workspace-grid">
      <section className="card">
        <div className="card-heading"><div><p className="eyebrow">MEMBER DIRECTORY</p><h2>Members</h2></div></div>
        <div className="inline-form"><input aria-label="Search members" placeholder="Search name, email, or phone" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Enter" && search()} /><button className="primary" onClick={search}>Search</button></div>
        <Notice error={error} success={message} />
        <div className="record-list">{rows.map((row) => <button key={row.id} className={profile?.member?.id === row.id ? "selected" : ""} onClick={() => select(row.id)}><strong>{row.name}</strong><span>{row.email}{row.phone ? ` · ${row.phone}` : ""}</span><small>{row.status}</small></button>)}</div>
      </section>
      <section className="card">
        {!profile ? <div className="empty"><h3>Select a member</h3><p>View value, visits, activity, and staff actions.</p></div> : <>
          <div className="card-heading"><div><p className="eyebrow">MEMBER PROFILE</p><h2>{profile.member.name}</h2><p className="muted">{profile.member.email}</p></div><div className="inline-form"><button className="danger" onClick={deactivate}>Deactivate</button>{(role === "owner" || role === "platform_admin") && <button className="danger" onClick={deleteMember} disabled={deleting}>{deleting ? "Deleting…" : "Delete permanently"}</button>}</div></div>
          <div className="stats">
            <div><span>Lifetime value</span><strong>${(profile.member.lifetime_value_cents / 100).toFixed(2)}</strong></div>
            <div><span>Visits</span><strong>{profile.member.visit_count}</strong></div>
            <div><span>Avg. days</span><strong>{profile.member.average_days_between_visits ?? "—"}</strong></div>
            <div><span>Last seen</span><strong>{profile.member.last_seen ? new Date(profile.member.last_seen).toLocaleDateString() : "—"}</strong></div>
            <div><span>Preferred location</span><strong>{profile.member.preferred_location ?? "—"}</strong></div>
          </div>
          {!club && <div className="action-grid">
            <form onSubmit={adjust} className="form-grid">
              <h3>Mug Club entitlement</h3>
              <Field label="Benefit key"><input required value={adjustment.benefitKey} onChange={(e) => setAdjustment({ ...adjustment, benefitKey: e.target.value })} /></Field>
              <Field label="Amount"><input required type="number" value={adjustment.delta} onChange={(e) => setAdjustment({ ...adjustment, delta: Number(e.target.value) })} /></Field>
              <Field label="Reason"><input required minLength={3} value={adjustment.reason} onChange={(e) => setAdjustment({ ...adjustment, reason: e.target.value })} /></Field>
              <button className="primary">Record adjustment</button>
            </form>
          </div>}
          <h3>Redemption timeline</h3>
          <div className="timeline">{profile.redemptions.length === 0 ? <p className="muted">No redemptions yet.</p> : profile.redemptions.map((item: AnyRow) => <div key={item.id}><strong>{item.benefit_key} × {item.quantity}</strong><span>{item.location_name}</span><time>{new Date(item.redeemed_at).toLocaleString()}</time></div>)}</div>
        </>}
      </section>
    </div>
    ) : (
      <PointsManager />
    )}
  </div>;
}

function PointsManager() {
  const [phone, setPhone] = useState("");
  const [member, setMember] = useState<AnyRow>();
  const [history, setHistory] = useState<AnyRow[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState(0);
  const [reason, setReason] = useState("");
  const [staged, setStaged] = useState(false);
  const [idemKey, setIdemKey] = useState("");

  async function lookup(e: FormEvent) {
    e.preventDefault();
    if (!phone) return;
    setBusy(true); setError(""); setMessage(""); setMember(undefined); setHistory([]); setStaged(false);
    try {
      const result = await api<{ member: AnyRow }>(`/api/admin/points/lookup?phone=${encodeURIComponent(phone)}`);
      setMember(result.member);
      const detail = await api<{ history: AnyRow[] }>(`/api/admin/points/members/${result.member.id}`);
      setHistory(detail.history || []);
      setIdemKey(crypto.randomUUID());
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function stageAdjustment(e: FormEvent) {
    e.preventDefault();
    if (amount === 0) {
      setError("Amount cannot be zero");
      return;
    }
    setStaged(true);
    setError("");
    setMessage("");
  }

  async function confirmAdjustment() {
    if (!member) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await api<{ before: number; after: number; delta: number }>(`/api/admin/points/members/${member.id}/adjustments`, {
        method: "POST",
        body: JSON.stringify({ delta: amount, reason, idempotencyKey: idemKey, confirm: true }),
      });
      setMessage(`Successfully adjusted ${response.delta > 0 ? '+' : ''}${response.delta} points (Balance: ${response.before} → ${response.after}).`);
      setAmount(0);
      setReason("");
      setStaged(false);
      // Refresh
      const result = await api<{ member: AnyRow }>(`/api/admin/points/lookup?phone=${encodeURIComponent(member.phone)}`);
      setMember(result.member);
      const detail = await api<{ history: AnyRow[] }>(`/api/admin/points/members/${result.member.id}`);
      setHistory(detail.history || []);
      setIdemKey(crypto.randomUUID());
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="workspace-grid">
      <section className="card">
        <div className="card-heading">
          <div><p className="eyebrow">POINTS SYSTEM</p><h2>Lookup Member</h2></div>
        </div>
        <form className="inline-form" onSubmit={lookup}>
          <input
            required
            aria-label="Phone number"
            placeholder="Exact phone number"
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            disabled={busy}
          />
          <button className="primary" disabled={busy}>Lookup</button>
        </form>
        <Notice error={error} success={message} />
        {!member && !busy && !error && <div className="empty" style={{marginTop: 20}}><h3>No member selected</h3><p>Enter an exact phone number to view points.</p></div>}
        {busy && !member && <p style={{marginTop: 20}} className="muted">Looking up member...</p>}
      </section>

      {member && (
        <section className="card">
          <div className="card-heading">
            <div>
              <p className="eyebrow">POINTS BALANCE</p>
              <h2>{member.name}</h2>
              <p className="muted">{member.phone}</p>
            </div>
          </div>

          <div className="metric-grid">
            <div className="metric">
              <span>Current points</span>
              <strong>{member.points_balance ?? 0}</strong>
            </div>
          </div>

          <div className="action-grid">
            {!staged ? (
              <form onSubmit={stageAdjustment} className="form-grid">
                <h3>Adjust points</h3>
                <Field label="Amount (positive to add, negative to deduct)"><input required type="number" step="1" value={amount} onChange={(e) => setAmount(Number(e.target.value))} disabled={busy} /></Field>
                <Field label="Reason (mandatory)"><input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} /></Field>
                <button className="primary" disabled={busy || !amount || !reason}>Stage adjustment</button>
              </form>
            ) : (
              <div className="form-grid" style={{background: 'var(--accent-soft)', padding: 16, borderRadius: 8}}>
                <h3>Confirm adjustment</h3>
                <p>Are you sure you want to <strong>{amount > 0 ? "add" : "deduct"} {Math.abs(amount)} points</strong> for <em>{member.name}</em>?</p>
                <p className="muted">Reason: {reason}</p>
                <div className="inline-form">
                  <button type="button" onClick={() => setStaged(false)} disabled={busy}>Cancel</button>
                  <button type="button" className="primary" onClick={confirmAdjustment} disabled={busy}>
                    {busy ? "Applying..." : "Confirm & Apply"}
                  </button>
                </div>
              </div>
            )}
          </div>

          <h3>Points History</h3>
          <div className="timeline">
            {history.length === 0 ? (
              <p className="muted">No points history.</p>
            ) : (
              history.map((item: AnyRow) => (
                <div key={item.id}>
                  <strong>{item.delta > 0 ? `+${item.delta}` : item.delta} pts</strong>
                  <span>{item.reason}</span>
                  <time>{new Date(item.created_at).toLocaleString()}</time>
                </div>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  );
}

type Benefit = { key: string; label: string; type: string; quantity?: number; period?: string; windowCap?: number; value?: string };
const emptyPlan = { name: "", description: "", priceCents: 0, billingCadence: "monthly", active: true, sortOrder: 0, benefits: [] as Benefit[] };

export function PlansPanel() {
  const [rows, setRows] = useState<AnyRow[]>([]);
  const [draft, setDraft] = useState(emptyPlan);
  const [editingId, setEditingId] = useState("");
  const [error, setError] = useState("");
  const [warning, setWarning] = useState<AnyRow>();
  async function load() { setRows((await api<{ plans: AnyRow[] }>("/api/admin/plans")).plans); }
  useEffect(() => { load().catch((cause) => setError(cause.message)); }, []);
  function addBenefit(type: "countable" | "standing") {
    setDraft({ ...draft, benefits: [...draft.benefits, type === "countable" ? { key: "", label: "", type, quantity: 1, period: "month" } : { key: "", label: "", type: "standing", value: "" }] });
  }
  function updateBenefit(index: number, values: Partial<Benefit>) {
    setDraft({ ...draft, benefits: draft.benefits.map((item, itemIndex) => itemIndex === index ? { ...item, ...values } : item) });
  }
  function edit(plan: AnyRow) {
    setEditingId(plan.id); setWarning(undefined);
    setDraft({ name: plan.name, description: plan.description ?? "", priceCents: plan.priceCents, billingCadence: plan.billingCadence, active: plan.active, sortOrder: plan.sortOrder, benefits: plan.benefits });
  }
  async function save(event: FormEvent, confirmBenefitKeyChange = false) {
    event.preventDefault(); setError("");
    try {
      await api(editingId ? `/api/admin/plans/${editingId}` : "/api/admin/plans", {
        method: editingId ? "PATCH" : "POST",
        body: JSON.stringify({ ...draft, confirmBenefitKeyChange }),
      });
      setDraft(emptyPlan); setEditingId(""); setWarning(undefined); await load();
    } catch (cause: any) {
      if (cause.payload?.warning) setWarning(cause.payload.warning);
      else setError(cause.message);
    }
  }
  async function deactivatePlan(id: string) {
    if (!confirm("Deactivate this plan? Existing membership history will be preserved.")) return;
    try { await api(`/api/admin/plans/${id}`, { method: "DELETE" }); if (editingId === id) { setEditingId(""); setDraft(emptyPlan); } await load(); }
    catch (cause) { setError((cause as Error).message); }
  }
  return <div className="workspace-grid"><section className="card"><p className="eyebrow">MEMBERSHIP TIERS</p><h2>Plans</h2><div className="record-list">{rows.map((plan) => <div className="staff-row" key={plan.id}><button className="record-main" onClick={() => edit(plan)}><strong>{plan.name}</strong><span>${(plan.priceCents / 100).toFixed(2)} · {plan.billingCadence}</span><small>{plan.benefits.length} benefits · {plan.active ? "active" : "inactive"}</small></button>{plan.active && <button className="danger" onClick={() => deactivatePlan(plan.id)}>Deactivate</button>}</div>)}</div></section>
    <section className="card"><div className="card-heading"><div><p className="eyebrow">VALIDATED FORM</p><h2>{editingId ? "Edit plan" : "Create plan"}</h2></div>{editingId && <button onClick={() => { setEditingId(""); setDraft(emptyPlan); }}>New plan</button>}</div>
      <form className="form-grid" onSubmit={save}>
        <div className="two-col"><Field label="Name"><input required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field><Field label="Price (cents)"><input required type="number" min="0" value={draft.priceCents} onChange={(e) => setDraft({ ...draft, priceCents: Number(e.target.value) })} /></Field></div>
        <Field label="Description"><input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></Field>
        <div className="two-col"><Field label="Cadence"><select value={draft.billingCadence} onChange={(e) => setDraft({ ...draft, billingCadence: e.target.value })}><option value="monthly">Monthly</option><option value="annual">Annual</option></select></Field><Field label="Sort order"><input type="number" value={draft.sortOrder} onChange={(e) => setDraft({ ...draft, sortOrder: Number(e.target.value) })} /></Field></div>
        <div className="section-heading"><h3>Benefits</h3><div><button type="button" onClick={() => addBenefit("countable")}>+ Countable</button><button type="button" onClick={() => addBenefit("standing")}>+ Standing</button></div></div>
        {draft.benefits.map((benefit, index) => <fieldset key={index}>
          <div className="two-col"><Field label="Permanent key"><input required pattern="[a-z0-9_-]+" value={benefit.key} onChange={(e) => updateBenefit(index, { key: e.target.value })} /></Field><Field label="Label"><input required value={benefit.label} onChange={(e) => updateBenefit(index, { label: e.target.value })} /></Field></div>
          {benefit.type === "countable" ? <div className="three-col"><Field label="Quantity"><input type="number" min="1" value={benefit.quantity} onChange={(e) => updateBenefit(index, { quantity: Number(e.target.value) })} /></Field><Field label="Period"><select value={benefit.period} onChange={(e) => updateBenefit(index, { period: e.target.value })}><option value="day">Day</option><option value="week">Week</option><option value="month">Month</option><option value="membership_period">Membership period</option></select></Field><Field label="Window cap (optional)"><input type="number" min="1" value={benefit.windowCap ?? ""} onChange={(e) => updateBenefit(index, { windowCap: e.target.value ? Number(e.target.value) : undefined })} /></Field></div> : <div className="two-col"><Field label="Type"><input value={benefit.type} onChange={(e) => updateBenefit(index, { type: e.target.value })} /></Field><Field label="Value"><input value={benefit.value} onChange={(e) => updateBenefit(index, { value: e.target.value })} /></Field></div>}
          <button type="button" className="text-danger" onClick={() => setDraft({ ...draft, benefits: draft.benefits.filter((_, i) => i !== index) })}>Remove benefit</button>
        </fieldset>)}
        {warning && <div className="warning"><strong>Benefit key history warning</strong><p>Keys {warning.usedKeys.join(", ")} appear in redemption history. Keys are permanent identifiers.</p><button type="button" onClick={(event) => save(event as any, true)}>Confirm key change</button></div>}
        <Notice error={error} /><button className="primary">{editingId ? "Save plan" : "Create plan"}</button>
      </form>
    </section></div>;
}

const emptyLocation = { name: "", kind: "fixed", address: "", timezone: "UTC", active: true, sortOrder: 0 };
export function LocationsPanel() {
  const [rows, setRows] = useState<AnyRow[]>([]);
  const [draft, setDraft] = useState(emptyLocation);
  const [editingId, setEditingId] = useState("");
  const [schedule, setSchedule] = useState<AnyRow[]>([]);
  const [error, setError] = useState("");
  async function load() { setRows((await api<{ locations: AnyRow[] }>("/api/admin/locations")).locations); }
  useEffect(() => { load().catch((cause) => setError(cause.message)); }, []);
  async function edit(row: AnyRow) {
    const detail = await api<{ location: AnyRow; schedule: AnyRow[] }>(`/api/admin/locations/${row.id}`);
    setEditingId(row.id); setDraft({ name: row.name, kind: row.kind, address: row.address ?? "", timezone: row.timezone, active: row.active, sortOrder: row.sortOrder }); setSchedule(detail.schedule);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    try { await api(editingId ? `/api/admin/locations/${editingId}` : "/api/admin/locations", { method: editingId ? "PATCH" : "POST", body: JSON.stringify(draft) }); setDraft(emptyLocation); setEditingId(""); setSchedule([]); await load(); }
    catch (cause) { setError((cause as Error).message); }
  }
  async function saveSchedule() {
    try { await api(`/api/admin/locations/${editingId}/schedule`, { method: "POST", body: JSON.stringify({ schedule }) }); }
    catch (cause) { setError((cause as Error).message); }
  }
  async function deactivateLocation(id: string) {
    if (!confirm("Deactivate this location? Its history will be preserved.")) return;
    try { await api(`/api/admin/locations/${id}`, { method: "DELETE" }); if (editingId === id) { setEditingId(""); setDraft(emptyLocation); setSchedule([]); } await load(); }
    catch (cause) { setError((cause as Error).message); }
  }
  return <div className="workspace-grid"><section className="card"><p className="eyebrow">OPERATING LOCATIONS</p><h2>Locations</h2><div className="record-list">{rows.map((row) => <div className="staff-row" key={row.id}><button className="record-main" onClick={() => edit(row)}><strong>{row.name}</strong><span>{row.address || "No address"}</span><small>{row.kind} · {row.active ? "active" : "inactive"}</small></button>{row.active && <button className="danger" onClick={() => deactivateLocation(row.id)}>Deactivate</button>}</div>)}</div></section>
    <section className="card"><h2>{editingId ? "Edit location" : "Add location"}</h2><form className="form-grid" onSubmit={save}><Field label="Name"><input required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field><div className="two-col"><Field label="Kind"><select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value })}><option value="fixed">Fixed</option><option value="mobile">Mobile</option></select></Field><Field label="Timezone"><input required value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })} /></Field></div><Field label="Address"><input value={draft.address} onChange={(e) => setDraft({ ...draft, address: e.target.value })} /></Field><Notice error={error} /><button className="primary">Save location</button></form>
      {editingId && draft.kind === "mobile" && <div className="subsection"><div className="section-heading"><h3>Weekly schedule</h3><button onClick={() => setSchedule([...schedule, { weekday: 1, venueName: "", address: "", startTime: "09:00", endTime: "17:00", active: true }])}>+ Time slot</button></div>{schedule.map((entry, index) => <fieldset key={index}><div className="three-col"><Field label="Day"><select value={entry.weekday} onChange={(e) => setSchedule(schedule.map((item, i) => i === index ? { ...item, weekday: Number(e.target.value) } : item))}>{["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map((day, dayIndex) => <option value={dayIndex} key={day}>{day}</option>)}</select></Field><Field label="Start"><input type="time" value={entry.startTime} onChange={(e) => setSchedule(schedule.map((item, i) => i === index ? { ...item, startTime: e.target.value } : item))} /></Field><Field label="End"><input type="time" value={entry.endTime} onChange={(e) => setSchedule(schedule.map((item, i) => i === index ? { ...item, endTime: e.target.value } : item))} /></Field></div><Field label="Venue"><input value={entry.venueName} onChange={(e) => setSchedule(schedule.map((item, i) => i === index ? { ...item, venueName: e.target.value } : item))} /></Field></fieldset>)}<button className="primary" onClick={saveSchedule}>Save schedule</button></div>}
    </section></div>;
}

export function StaffPanel() {
  const [rows, setRows] = useState<AnyRow[]>([]);
  const [draft, setDraft] = useState({ email: "", name: "", role: "staff", temporaryPassword: "", permissions: {} });
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  async function load() { setRows((await api<{ staff: AnyRow[] }>("/api/admin/staff")).staff); }
  useEffect(() => { load().catch((cause) => setError(cause.message)); }, []);
  async function createAccount(event: FormEvent) { event.preventDefault(); setError(""); setSuccess(""); try { await api("/api/admin/staff", { method: "POST", body: JSON.stringify(draft) }); setDraft({ email: "", name: "", role: "staff", temporaryPassword: "", permissions: {} }); await load(); setSuccess("Account created. No email was sent; the person can sign in with the temporary password or use Forgot password."); } catch (cause) { setError((cause as Error).message); } }
  async function update(id: string, values: AnyRow) { try { await api(`/api/admin/staff/${id}`, { method: "PATCH", body: JSON.stringify(values) }); await load(); } catch (cause) { setError((cause as Error).message); } }
  async function resetPin(id: string) { const pin = prompt("Enter a new 4–8 digit PIN"); if (!pin) return; try { await api(`/api/admin/staff/${id}/reset-pin`, { method: "POST", body: JSON.stringify({ pin }) }); } catch (cause) { setError((cause as Error).message); } }
  async function resetPassword(id: string) { const password = prompt("Enter a new password (at least 12 characters)"); if (!password) return; try { await api(`/api/admin/staff/${id}/reset-password`, { method: "POST", body: JSON.stringify({ password }) }); } catch (cause) { setError((cause as Error).message); } }
  return <div className="workspace-grid"><section className="card"><p className="eyebrow">TENANT TEAM</p><h2>Staff</h2><Notice error={error} /><div className="record-list">{rows.map((row) => <div className="staff-row staff-permissions" key={row.id}><div><strong>{row.name}</strong><span>{row.email}</span></div><select aria-label={`Role for ${row.name}`} value={row.role} onChange={(e) => update(row.id, { role: e.target.value })}><option value="owner">Owner</option><option value="manager">Manager</option><option value="staff">Staff</option></select><div className="permission-set">{["members", "redemptions", "reports"].map((permission) => <label key={permission}><input type="checkbox" checked={Boolean(row.permissions?.[permission])} onChange={(e) => update(row.id, { permissions: { ...row.permissions, [permission]: e.target.checked } })} />{permission}</label>)}</div><button onClick={() => resetPassword(row.id)}>Reset password</button><button onClick={() => resetPin(row.id)}>Reset PIN</button></div>)}</div></section>
    <section className="card"><p className="eyebrow">NEW ACCOUNT</p><h2>Add staff member</h2><p className="muted">Creates an active account immediately; no invitation email is sent. The person can sign in with the temporary password or use Forgot password.</p><Notice success={success} /><form className="form-grid" onSubmit={createAccount}><Field label="Name"><input required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field><Field label="Email"><input required type="email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} /></Field><Field label="Role"><select value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value })}><option value="staff">Staff</option><option value="manager">Manager</option><option value="owner">Owner</option></select></Field><Field label="Temporary password"><input required minLength={12} type="password" autoComplete="new-password" value={draft.temporaryPassword} onChange={(e) => setDraft({ ...draft, temporaryPassword: e.target.value })} /></Field><button className="primary">Create account</button></form></section></div>;
}

const reportOptions = [
  ["active-memberships", "Active memberships over time"],
  ["membership-changes", "New vs churned"],
  ["redemptions-by-benefit", "Redemptions by benefit"],
  ["redemption-cost", "Redemption cost"],
  ["visits-by-location", "Visits by location"],
  ["revenue-by-plan", "Revenue by plan"],
  ["at-risk-members", "Members at risk"],
];
export function ReportsPanel() {
  const [report, setReport] = useState("active-memberships");
  const [start, setStart] = useState(new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
  const [end, setEnd] = useState(new Date().toISOString().slice(0, 10));
  const [rows, setRows] = useState<AnyRow[]>([]);
  const [error, setError] = useState("");
  const query = `start=${encodeURIComponent(`${start}T00:00:00.000Z`)}&end=${encodeURIComponent(`${end}T23:59:59.999Z`)}`;
  async function run() { try { setRows((await api<{ rows: AnyRow[] }>(`/api/admin/reports/${report}?${query}`)).rows); } catch (cause) { setError((cause as Error).message); } }
  return <section className="card"><div className="card-heading"><div><p className="eyebrow">INDEXED AGGREGATES</p><h2>Reports</h2></div><button className="primary" onClick={run}>Run report</button></div><div className="filters"><Field label="Report"><select value={report} onChange={(e) => setReport(e.target.value)}>{reportOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field><Field label="From"><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field><Field label="To"><input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field><a className="button-link" href={`/api/admin/reports/${report}?${query}&format=csv`}>Export CSV</a></div><Notice error={error} />{rows.length === 0 ? <div className="empty"><h3>No report rows</h3><p>Choose a date range and run this report.</p></div> : <div className="table-wrap"><table><thead><tr>{Object.keys(rows[0]).map((key) => <th key={key}>{key.replaceAll("_", " ")}</th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={index}>{Object.keys(rows[0]).map((key) => <td key={key} className={typeof row[key] === "number" ? "ui-num" : /^\d{4}-\d{2}-\d{2}/.test(String(row[key] ?? "")) ? "ui-mono" : undefined}>{String(row[key] ?? "")}</td>)}</tr>)}</tbody></table></div>}</section>;
}

export function SettingsPanel({ role = "owner", onModeChange }: { role?: string; onModeChange?: () => void }) {
  const [settings, setSettings] = useState<AnyRow>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => { api<{ settings: AnyRow }>("/api/admin/settings").then((payload) => setSettings(payload.settings)).catch((cause) => setError(cause.message)); }, []);
  async function changeMode(next: string) {
    if (!confirm(next === "club" ? "Switch to club mode? Points, reward redemption and POS are disabled." : "Switch to legacy loyalty mode?")) return;
    try { await api("/api/admin/settings", { method: "PATCH", body: JSON.stringify({ operatingMode: next }) }); setMessage("Operating mode updated."); onModeChange?.(); }
    catch (cause) { setError((cause as Error).message); }
  }
  if (!settings) return <section className="card"><Notice error={error} /><p>Loading settings…</p></section>;
  async function save() { if (!settings) return; try { await api("/api/admin/settings", { method: "PATCH", body: JSON.stringify({ vocabulary: settings.vocabulary, features: settings.features, homeLayout: settings.homeLayout, tabs: settings.tabs, orderingMode: settings.orderingMode }) }); setMessage("Tenant settings saved."); } catch (cause) { setError((cause as Error).message); } }
  return <section className="card"><div className="card-heading"><div><p className="eyebrow">TENANT CONFIGURATION</p><h2>Tenant settings</h2></div><button className="primary" onClick={save}>Save settings</button></div><Notice error={error} success={message} /><div className="form-grid"><div className="status-card"><strong>Operating mode</strong><select aria-label="Operating mode" disabled={role !== "owner"} value={settings.operatingMode ?? "loyalty"} onChange={(e) => changeMode(e.target.value)}><option value="loyalty">Legacy loyalty</option><option value="club">Club membership</option></select><small>Club mode disables points, reward and benefit redemption, and POS. Legacy loyalty is untouched.{role !== "owner" ? " Only owners can change this." : ""}</small></div><div className="two-col"><Field label="Home layout"><select value={settings.homeLayout} onChange={(e) => setSettings({ ...settings, homeLayout: e.target.value })}><option value="hero_pass">Hero pass</option><option value="catalog_first">Catalog first</option><option value="sunlit-welcome">Sunlit welcome</option><option value="neon-catalog">Neon catalog</option></select></Field><Field label="Ordering mode"><input value={settings.orderingMode} onChange={(e) => setSettings({ ...settings, orderingMode: e.target.value })} /></Field></div><Field label="Tab set (comma separated)"><input value={settings.tabs.join(", ")} onChange={(e) => setSettings({ ...settings, tabs: e.target.value.split(",").map((item) => item.trim()).filter(Boolean) })} /></Field><div className="two-col"><KeyValueEditor title="Vocabulary" value={settings.vocabulary} onChange={(v) => setSettings({ ...settings, vocabulary: v })} /><KeyValueEditor title="Feature flags" value={settings.features} onChange={(v) => setSettings({ ...settings, features: v })} /></div><div className="status-card"><strong>Stripe connection</strong><span>{settings.stripe.connected ? `Connected (${settings.stripe.accountId})` : "Not connected"}</span><small>{settings.stripe.onboardingComplete ? "Onboarding complete" : "Onboarding incomplete"}</small></div></div></section>;
}

function KeyValueEditor({ title, value, onChange }: { title: string; value: AnyRow; onChange: (value: AnyRow) => void }) {
  // Structured values (module settings such as coldBeer) are managed elsewhere and kept as-is.
  const entries = Object.entries(value).filter(([, item]) => item === null || typeof item !== "object");
  return <fieldset><legend>{title}</legend>{entries.map(([key, item]) => <div className="key-value" key={key}><input aria-label={`${title} key`} value={key} readOnly /><input aria-label={`${title} value`} value={String(item)} onChange={(e) => onChange({ ...value, [key]: e.target.value })} /><button type="button" onClick={() => { const next = { ...value }; delete next[key]; onChange(next); }}>×</button></div>)}<button type="button" onClick={() => onChange({ ...value, [`key_${entries.length + 1}`]: "" })}>+ Add field</button></fieldset>;
}