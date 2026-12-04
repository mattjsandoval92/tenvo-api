import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { subscriptionDisplay, type MemberSubscription } from "./member-subscription";
import { Badge, Button } from "./ui2";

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
  if (error && !d) return <p className="mp-error" role="alert">{error}</p>;
  if (!d) return <div className="mp-card mp-muted" role="status">Loading your card…</div>;
  const { active, scheduled, paidThrough } = subscriptionDisplay(d.membership);
  const date = paidThrough ? <time dateTime={paidThrough}>{new Date(paidThrough).toLocaleString(undefined, { year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })}</time> : null;
  const statusWord = d.membership?.status ? d.membership.status.charAt(0).toUpperCase() + d.membership.status.slice(1) : "No membership";
  return <section className="mp-card" aria-label="Member card">
    <div className="mp-card__top">
      <div><h2>{d.member.name || "Member"}</h2><div className="mp-card__badges">{d.membership?.tier && <Badge tone="neutral">{d.membership.tier}</Badge>}<Badge tone={active ? "success" : "neutral"}>{statusWord}</Badge></div></div>
    </div>
    <div className="mp-card__code"><span>Member code</span><strong aria-label="Member code">{d.lookupCode}</strong></div>
    {scheduled && <div className="mp-card__notice" role="status" data-testid="scheduled-cancellation">
      <p><strong>Cancellation scheduled.</strong> {date ? <>Paid through {date}.</> : "The paid-through date is unavailable. Refresh your card to confirm it."}</p>
      <p>{active ? "You keep access until then. Your membership won't renew." : "Your membership isn't active, and scheduling cancellation doesn't restore it."}</p>
    </div>}
    {d.membership?.status === "canceled" && <p className="mp-muted">Membership cancelled. Access isn't active.{date && <> Last paid through {date}.</>}</p>}
    {d.membership?.status === "expired" && <p className="mp-muted">Membership expired. Access isn't active.{date && <> Last paid through {date}.</>}</p>}
    {error && <p className="mp-error" role="alert">{error}</p>}
    {expanded && (active ? <div className="mp-card__qr"><QRCodeSVG value={d.qrPayload} size={208} marginSize={2} /></div> : <p className="mp-muted">Your membership isn't active, so there's no check-in code to show.</p>)}
    <Button size="lg" block onClick={() => onExpandedChange(!expanded)}>{expanded ? "Hide check-in code" : "Show check-in code"}</Button>
  </section>;
}
