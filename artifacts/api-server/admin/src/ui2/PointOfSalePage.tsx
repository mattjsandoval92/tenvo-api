/* v2 Point of sale: which POS the business uses (Tenvo sets it on the client page), how its purchases reach
   points, the Clover connection, and purchases received in the last 30 days. */
import { useCallback, useEffect, useState } from "react";
import { Link2, Link2Off, Receipt } from "lucide-react";
import { api } from "../api";
import { Badge, Button, Card, EmptyState, LoadingRows, Message, PageHeader, StatTile, errorText } from "./index";
import "./pages.css";

type Provider = "manual" | "square" | "shift4" | "clover" | "toast" | "arryved" | "lightspeed" | "spoton" | "other";
type PosStatus = {
  provider: Provider;
  connection: "connect" | "settings" | "partner" | "none";
  clover: { configured: boolean; sandbox: boolean | null; status: "connected" | "disconnected" | "error"; merchantId: string | null; connectedAt: string | null; lastError: string | null };
  purchases: Array<{ provider: string; purchases: number; matched: number; unmatched: number; points: number; last_purchase_at: string | null }>;
};

export const POS_NAMES: Record<Provider, string> = {
  manual: "Not chosen yet", square: "Square", shift4: "Shift4 (SkyTab)", clover: "Clover", toast: "Toast",
  arryved: "Arryved", lightspeed: "Lightspeed", spoton: "SpotOn", other: "Another POS",
};

const OUTCOME: Record<string, string> = {
  connected: "Clover is connected. Paid orders from now on earn points for members.",
  expired: "That Clover sign-in took too long. Try connecting again.",
  merchant_in_use: "That Clover account is already connected to another business on Tenvo.",
  not_configured: "Clover isn't set up on Tenvo yet.",
};

function howItWorks(s: PosStatus): string {
  switch (s.provider) {
    case "clover": return "Paid Clover orders earn 1 point per dollar before tax, when the customer's phone or email matches a member. Refunds take the points back.";
    case "square": return "Square is connected from the Square connection page.";
    case "shift4": return "Shift4 sends purchases to Tenvo directly. See the POS connection page.";
    case "toast": case "arryved": case "lightspeed": case "spoton":
      return `Tenvo is applying for ${POS_NAMES[s.provider]} partner access. Until then, staff find the member on Loyalty › Points and type the check total.`;
    case "other": return "This POS doesn't connect to Tenvo yet. Staff find the member on Loyalty › Points and type the check total.";
    default: return "Tell Tenvo which POS you use, and we'll set up the connection. Until then, staff find the member on Loyalty › Points and type the check total.";
  }
}

export function PointOfSalePage() {
  const [data, setData] = useState<PosStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice] = useState(() => {
    const q = new URLSearchParams(window.location.search).get("clover");
    return q ? OUTCOME[q] ?? "Clover didn't connect. Try again." : "";
  });
  const load = useCallback(async () => {
    setError("");
    try { setData(await api<PosStatus>("/api/admin/pos")); } catch (e) { setError(errorText(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const connect = async () => {
    setBusy(true); setError("");
    try { const r = await api<{ authorizationUrl: string }>("/api/admin/pos/clover/connect", { method: "POST" }); window.location.assign(r.authorizationUrl); }
    catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const disconnect = async () => {
    if (!window.confirm("Disconnect Clover? Purchases stop earning points until you connect again.")) return;
    setBusy(true); setError("");
    try { await api("/api/admin/pos/clover/disconnect", { method: "POST" }); await load(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };

  if (!data && !error) return <div className="tv-pg"><LoadingRows label="Loading point of sale" /></div>;
  const totals = (data?.purchases ?? []).reduce((t, p) => ({ purchases: t.purchases + p.purchases, matched: t.matched + p.matched, points: t.points + p.points }), { purchases: 0, matched: 0, points: 0 });
  const clover = data?.clover;
  const connected = clover?.status === "connected";

  return <div className="tv-pg" data-testid="pos-page">
    <PageHeader title="Point of sale" status={data ? howItWorks(data) : undefined}
      badge={data ? <Badge tone={data.provider === "manual" ? "neutral" : "info"}>{POS_NAMES[data.provider] ?? data.provider}</Badge> : undefined} />
    {notice && <Message tone={notice.startsWith("Clover is connected") ? "ok" : "error"}>{notice}</Message>}
    {error && <Message>{error}</Message>}

    {data?.provider === "clover" && clover && <Card title="Clover"
      action={connected ? <Badge tone="success">Connected</Badge> : clover.status === "error" ? <Badge tone="danger">Needs attention</Badge> : <Badge>Not connected</Badge>}>
      <div className="tv-pg-pad">
        {!clover.configured ? <p className="tv-pg-note">Clover isn't set up on Tenvo yet. Tenvo will let you know when you can connect.</p>
          : connected ? <div className="tv-pg-row">
              <span className="tv-pg-note">Merchant {clover.merchantId}{clover.sandbox ? " (Clover test account)" : ""}</span>
              <Button variant="secondary" icon={<Link2Off size={16} />} onClick={disconnect} disabled={busy}>Disconnect</Button>
            </div>
          : <div className="tv-pg-row">
              <span className="tv-pg-note">{clover.lastError ?? "Sign in with Clover to send paid orders to Tenvo. Tenvo only reads orders; it never changes anything in Clover."}</span>
              <Button variant="primary" icon={<Link2 size={16} />} onClick={connect} disabled={busy}>Connect Clover</Button>
            </div>}
      </div>
    </Card>}

    <Card title="Last 30 days">
      {totals.purchases === 0
        ? <EmptyState icon={<Receipt size={20} />} title="No purchases yet" body="Purchases from a connected POS show here." />
        : <div className="tv-pg-grid2 tv-pg-pad">
            <StatTile label="Purchases received" value={totals.purchases.toLocaleString()} />
            <StatTile label="Matched to members" value={totals.matched.toLocaleString()} note={`${Math.round((totals.matched / totals.purchases) * 100)}% of purchases`} />
            <StatTile label="Points earned" value={Math.round(totals.points).toLocaleString()} />
          </div>}
    </Card>
  </div>;
}
