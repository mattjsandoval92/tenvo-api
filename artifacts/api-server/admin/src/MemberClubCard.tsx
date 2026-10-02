import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { subscriptionDisplay, type MemberSubscription } from "./member-subscription";

type Ident = { lookupCode: string; qrPayload: string; member: { id: string; name: string }; membership: MemberSubscription | null };
const FRESH_MS = 60_000;
export function MemberClubCard({ apiBase = "", tenantSlug, getToken, expanded, onExpandedChange, refreshKey = 0, onMembershipChange }: { apiBase?: string; tenantSlug?: string; getToken: () => string | undefined | Promise<string | undefined>; expanded: boolean; onExpandedChange: (v: boolean) => void; refreshKey?: number; onMembershipChange?: (membership: MemberSubscription | null | undefined) => void }) {
  const [d, setD] = useState<Ident>();
  const [error, setError] = useState("");
  const alive = useRef(true);
  const load = useCallback(async () => {
    try {
      const t = await getToken();
      const r = await fetch(`${apiBase}/api/me/identification`, { headers: { ...(t ? { Authorization: `Bearer ${t}` } : {}), ...(tenantSlug ? { "X-Tenant-Slug": tenantSlug, "X-Tenant-Id": tenantSlug } : {}) } });
      if (!r.ok) throw new Error(r.status === 401 ? "Sign in again to view your card." : "Could not load your card.");
      const j = await r.json();
      if (alive.current) { setD(j); setError(""); onMembershipChange?.(j.membership); }
    } catch (e) { if (alive.current) { setError((e as Error).message); onMembershipChange?.(undefined); } }
  }, [apiBase, tenantSlug, getToken, onMembershipChange]);
  useEffect(() => {
    alive.current = true;
    load();
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onVis);
    const timer = window.setInterval(load, FRESH_MS);
    return () => { alive.current = false; document.removeEventListener("visibilitychange", onVis); window.removeEventListener("focus", onVis); window.clearInterval(timer); };
  }, [load, refreshKey]);
  useEffect(() => { if (expanded) load(); }, [expanded, load]);
  if (error && !d) return <p className="error" role="alert">{error}</p>;
  if (!d) return <div className="club-card muted">Loading card...</div>;
  const { active, scheduled, paidThrough } = subscriptionDisplay(d.membership);
  const date = paidThrough ? <time dateTime={paidThrough}>{new Date(paidThrough).toLocaleString(undefined, { year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })}</time> : null;
  return <div className="club-card">
    <p className="eyebrow">CLUB MEMBER</p><h2>{d.member.name}</h2>
    <div><span className="pill">{d.membership?.tier ?? "No membership"}</span> <span className="pill">{d.membership?.status ?? "inactive"}</span></div>
    <div className="code" aria-label="Member code">{d.lookupCode}</div>
    {scheduled && <div role="status" data-testid="scheduled-cancellation">
      <p><strong>Cancellation scheduled.</strong> {date ? <>Paid-through date: {date}.</> : "The paid-through date is unavailable. Refresh your card to confirm it."}</p>
      <p className="muted">{active ? "You keep membership access until that date. Your subscription will not renew." : "Membership access is not active. Scheduling cancellation does not restore access."}</p>
    </div>}
    {d.membership?.status === "canceled" && <p className="muted">Membership canceled. Access is not active.{date && <> Last paid-through date: {date}.</>}</p>}
    {d.membership?.status === "expired" && <p className="muted">Membership expired. Access is not active.{date && <> Last paid-through date: {date}.</>}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {expanded && (active ? <div className="club-qr"><QRCodeSVG value={d.qrPayload} size={200} /></div> : <p className="muted">Membership is not active, so no QR is shown.</p>)}
    <button onClick={() => onExpandedChange(!expanded)}>{expanded ? "Hide QR" : "Show QR to check in"}</button>
  </div>;
}
