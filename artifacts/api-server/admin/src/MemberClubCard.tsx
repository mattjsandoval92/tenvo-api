import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";

type Ident = { lookupCode: string; qrPayload: string; member: { id: string; name: string }; membership: { tier: string; status: string; currentPeriodEnd: string } | null };
const FRESH_MS = 60_000;
export function MemberClubCard({ apiBase = "", tenantSlug, getToken, expanded, onExpandedChange }: { apiBase?: string; tenantSlug?: string; getToken: () => string | undefined | Promise<string | undefined>; expanded: boolean; onExpandedChange: (v: boolean) => void }) {
  const [d, setD] = useState<Ident>();
  const [error, setError] = useState("");
  const alive = useRef(true);
  const load = useCallback(async () => {
    try {
      const t = await getToken();
      const r = await fetch(`${apiBase}/api/me/identification`, { headers: { ...(t ? { Authorization: `Bearer ${t}` } : {}), ...(tenantSlug ? { "X-Tenant-Slug": tenantSlug, "X-Tenant-Id": tenantSlug } : {}) } });
      if (!r.ok) throw new Error(r.status === 401 ? "Sign in again to view your card." : "Could not load your card.");
      const j = await r.json();
      if (alive.current) { setD(j); setError(""); }
    } catch (e) { if (alive.current) setError((e as Error).message); }
  }, [apiBase, tenantSlug, getToken]);
  useEffect(() => {
    alive.current = true;
    load();
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onVis);
    const timer = window.setInterval(load, FRESH_MS);
    return () => { alive.current = false; document.removeEventListener("visibilitychange", onVis); window.removeEventListener("focus", onVis); window.clearInterval(timer); };
  }, [load]);
  useEffect(() => { if (expanded) load(); }, [expanded, load]);
  if (error && !d) return <p className="error" role="alert">{error}</p>;
  if (!d) return <div className="club-card muted">Loading card...</div>;
  const active = d.membership?.status === "active";
  return <div className="club-card">
    <p className="eyebrow">CLUB MEMBER</p><h2>{d.member.name}</h2>
    <div><span className="pill">{d.membership?.tier ?? "No membership"}</span> <span className="pill">{d.membership?.status ?? "inactive"}</span></div>
    <div className="code" aria-label="Member code">{d.lookupCode}</div>
    {error && <p className="error" role="alert">{error}</p>}
    {expanded && (active ? <div className="club-qr"><QRCodeSVG value={d.qrPayload} size={200} /></div> : <p className="muted">Membership is not active, so no QR is shown.</p>)}
    <button onClick={() => onExpandedChange(!expanded)}>{expanded ? "Hide QR" : "Show QR to check in"}</button>
  </div>;
}
