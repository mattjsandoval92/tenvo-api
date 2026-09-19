import { useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { api, type Session } from "./api";

type Location = { id: string; name: string };
type Reward = { id: string; name: string; points: number; available: boolean };
type Member = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  spendableBalance: number;
  lifetimeEarned: number;
};
type History = {
  id: string;
  delta: number;
  reason: string;
  created_at: string;
  reward_name?: string;
  rewardName?: string;
  staff_user_id?: string;
  staffUserId?: string;
};

const hammerTheme = {
  "--points-primary": "#F1D123",
  "--points-surface": "#252524",
  "--points-secondary": "#409546",
  "--points-success": "#338F3C",
  "--points-black": "#000000",
  "--points-white": "#FFFFFF",
} as CSSProperties;

export function PointsPanel({ session }: { session: Session }) {
  const [query, setQuery] = useState("");
  const [member, setMember] = useState<Member | null>(null);
  const [rewards, setRewards] = useState<Reward[]>([]);
  const [history, setHistory] = useState<History[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [locationId, setLocationId] = useState("");
  const [pendingReward, setPendingReward] = useState<Reward | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const canAdjust = ["manager", "owner", "platform_admin"].includes(session.staff.role);

  useEffect(() => {
    api<{ locations: Location[] }>("/api/staff/locations")
      .then(({ locations: rows }) => {
        setLocations(rows);
        setLocationId(rows[0]?.id ?? "");
      })
      .catch((cause) => setError(cause.message));
  }, []);

  async function loadMember(memberId: string) {
    const detail = await api<{ member: Member; rewards: Reward[]; history: History[] }>(
      `/api/admin/points/members/${memberId}`,
    );
    setMember(detail.member);
    setRewards(detail.rewards);
    setHistory(detail.history);
  }

  async function lookup(event: FormEvent) {
    event.preventDefault();
    const value = query.trim();
    if (!value || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const key = value.includes("@") ? "email" : value.toUpperCase().startsWith("PASS-") ? "pass" : "phone";
      const result = await api<{ member: Member }>(
        `/api/admin/points/lookup?${key}=${encodeURIComponent(value)}`,
      );
      await loadMember(result.member.id);
    } catch (cause) {
      setMember(null);
      setRewards([]);
      setHistory([]);
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function redeem() {
    if (!member || !pendingReward || !locationId || busy) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/admin/points/redeem", {
        method: "POST",
        body: JSON.stringify({
          memberId: member.id,
          rewardId: pendingReward.id,
          locationId,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setMessage(`${pendingReward.name} redeemed.`);
      setPendingReward(null);
      await loadMember(member.id);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function adjust(event: FormEvent) {
    event.preventDefault();
    if (!member || busy) return;
    const amount = Number(delta);
    setBusy(true);
    setError("");
    try {
      await api(`/api/admin/points/members/${member.id}/adjustments`, {
        method: "POST",
        body: JSON.stringify({
          delta: amount,
          reason: reason.trim(),
          idempotencyKey: crypto.randomUUID(),
          confirm: true,
        }),
      });
      setMessage(`Balance adjusted by ${amount > 0 ? "+" : ""}${amount} points.`);
      setAdjusting(false);
      setDelta("");
      setReason("");
      await loadMember(member.id);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="points-workspace" style={hammerTheme}>
      <header className="points-header">
        <div>
          <p className="eyebrow">HAMMER BURGER PILOT</p>
          <h2>Hammer Points</h2>
          <p>Look up a member, confirm their balance, and redeem points rewards.</p>
        </div>
      </header>

      <section className="points-card">
        <form className="points-lookup" onSubmit={lookup}>
          <label>
            Member lookup
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Phone, email, or pass ID" required />
          </label>
          <label>
            Location
            <select value={locationId} onChange={(event) => setLocationId(event.target.value)}>
              {locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select>
          </label>
          <button className="points-primary" disabled={busy}>{busy ? "Loading…" : "Find member"}</button>
        </form>
        {error && <p className="error" role="alert">{error}</p>}
        {message && <p className="success" role="status">{message}</p>}
      </section>

      {member && (
        <>
          <section className="points-summary">
            <div><span>Member</span><strong>{member.name}</strong><small>{member.email || member.phone || "Active member"}</small></div>
            <div><span>Spendable balance</span><strong>{member.spendableBalance.toLocaleString()}</strong><small>points available now</small></div>
            <div><span>Lifetime earned</span><strong>{member.lifetimeEarned.toLocaleString()}</strong><small>purchase points earned</small></div>
          </section>

          <section className="points-card">
            <div className="points-section-heading">
              <div><p className="eyebrow">REWARDS</p><h3>Choose a reward</h3></div>
              {canAdjust && <button onClick={() => setAdjusting(true)}>Adjust balance</button>}
            </div>
            <div className="reward-grid">
              {rewards.map((reward) => (
                <article key={reward.id} className="reward-card">
                  <div><span>{reward.name}</span><strong>{reward.points} points</strong></div>
                  <button className="points-primary" disabled={!reward.available || !locationId || busy} onClick={() => setPendingReward(reward)}>
                    {reward.available ? "Redeem" : "Not enough points"}
                  </button>
                </article>
              ))}
            </div>
          </section>

          <section className="points-card">
            <div className="points-section-heading"><div><p className="eyebrow">ACTIVITY</p><h3>Points history</h3></div></div>
            <div className="points-activity">
              {history.length === 0 && <p className="muted">No points activity yet.</p>}
              {history.map((item) => (
                <div key={item.id}>
                  <span><strong>{item.rewardName || item.reward_name || item.reason.replaceAll("_", " ")}</strong><small>{new Date(item.created_at).toLocaleString()}</small></span>
                  <b className={item.delta >= 0 ? "positive" : ""}>{item.delta > 0 ? "+" : ""}{item.delta}</b>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      {pendingReward && (
        <div className="points-modal" role="dialog" aria-modal="true" aria-labelledby="reward-confirm-title">
          <section>
            <p className="eyebrow">CONFIRM REDEMPTION</p>
            <h3 id="reward-confirm-title">{pendingReward.name}</h3>
            <p>Spend {pendingReward.points} points from {member?.name} at {locations.find((location) => location.id === locationId)?.name}?</p>
            <div><button onClick={() => setPendingReward(null)} disabled={busy}>Cancel</button><button className="points-primary" onClick={redeem} disabled={busy}>{busy ? "Redeeming…" : "Confirm redemption"}</button></div>
          </section>
        </div>
      )}

      {adjusting && (
        <div className="points-modal" role="dialog" aria-modal="true" aria-labelledby="adjust-title">
          <section>
            <form onSubmit={adjust}>
              <p className="eyebrow">MANAGER ACTION</p>
              <h3 id="adjust-title">Adjust balance</h3>
              <label>Point change<input type="number" step="1" value={delta} onChange={(event) => setDelta(event.target.value)} required /></label>
              <label>Reason<input value={reason} onChange={(event) => setReason(event.target.value)} minLength={3} maxLength={240} required /></label>
              <p className="muted">This action is recorded with your staff identity and reason.</p>
              <div><button type="button" onClick={() => setAdjusting(false)} disabled={busy}>Cancel</button><button className="points-primary" disabled={busy}>Confirm adjustment</button></div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}