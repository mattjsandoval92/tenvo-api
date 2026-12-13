/* v2 Shop: the owner connects their Shopify store (OAuth, Shopify-hosted approval) and sees store
   numbers for the last 7, 30 or 60 days. Read-only: Tenvo asks for orders and products, nothing else. */
import { useEffect, useState } from "react";
import { RefreshCw, ShoppingBag } from "lucide-react";
import { api } from "../api";
import { Badge, Button, Card, EmptyState, Field, LoadingRows, Message, Money, Segmented, StatTile, errorText } from "./index";
import "./bars.css";
import "./content.css";
import "./shop.css";

type Status = { available: boolean; status: "connected" | "error" | "disconnected" | null; shop: string | null; shopName: string | null; currency: string | null; connectedAt: string | null; lastError: string | null };
type Kpis = {
  shop: string; shopName: string; currency: string; days: number; since: string;
  sales: number; orders: number; averageOrder: number; units: number; refundedOrders: number; productCount: number | null;
  daily: Array<{ date: string; sales: number; orders: number }>;
  topProducts: Array<{ title: string; units: number; sales: number }>;
  recentOrders: Array<{ name: string; createdAt: string; total: number; status: string }>;
  fetchedAt: string; truncated: boolean;
};
type Days = "7" | "30" | "60";

const OUTCOME: Record<string, [ "ok" | "error", string ]> = {
  connected: ["ok", "Your Shopify store is connected."],
  configuration: ["error", "Shopify isn't set up on Tenvo yet. We're finishing it on our side."],
  invalid_shop: ["error", "That doesn't look like a Shopify store address."],
  invalid_state: ["error", "That connection attempt couldn't be verified. Start again here."],
  expired_state: ["error", "That connection attempt expired. Start again here."],
  invalid_hmac: ["error", "Shopify's signature didn't match. Start again here."],
  scope: ["error", "Shopify didn't grant access to orders and products. Connect again and approve both."],
  provider: ["error", "Shopify didn't answer as expected. Try again in a minute."],
};
const cents = (n: number) => Math.round(n * 100);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const statusWord = (s: string) => s === "CANCELLED" ? "Cancelled" : s ? s.toLowerCase().replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase()) : "Open";

function readOutcome(): string | null {
  const q = new URLSearchParams(window.location.search);
  const o = q.get("shopify");
  if (o) { q.delete("shopify"); const qs = q.toString(); window.history.replaceState(window.history.state, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`); }
  return o;
}

export function ShopPage() {
  const [outcome] = useState(readOutcome);
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState("");
  const load = () => api<Status>("/api/admin/shopify").then((s) => { setStatus(s); setError(""); }).catch((e) => setError(errorText(e)));
  useEffect(() => { void load(); }, []);

  const note = outcome ? OUTCOME[outcome] ?? OUTCOME.provider : null;
  if (error && !status) return <Message>{error}</Message>;
  if (!status) return <LoadingRows label="Loading your store" />;
  return <div className="tv-shop">
    {note && <Message tone={note[0]}>{note[1]}</Message>}
    {status.status === "connected"
      ? <Connected status={status} onDisconnected={setStatus} />
      : <Connect status={status} />}
  </div>;
}

function Connect({ status }: { status: Status }) {
  const [shop, setShop] = useState(status.shop ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function connect() {
    setError("");
    if (!shop.trim()) { setError("Enter your store's Shopify address."); return; }
    setBusy(true);
    try {
      const { authorizationUrl } = await api<{ authorizationUrl: string }>("/api/admin/shopify/connect", { method: "POST", body: JSON.stringify({ shop: shop.trim() }) });
      window.location.assign(authorizationUrl);
    } catch (e) { setError(errorText(e)); setBusy(false); }
  }
  return <Card title="Connect your Shopify store">
    <div className="tv-shop__connect">
      {status.status === "error" && <Message>Tenvo lost access to {status.shopName || status.shop}. Connect it again to keep your numbers up to date.</Message>}
      <p className="tv-body tv-faint">See sales, orders and best sellers from your store next to everything else in Tenvo. You'll approve the connection on Shopify. Tenvo can read orders and products only. It can't change your store.</p>
      {!status.available && <Message>Shopify connections aren't switched on for Tenvo yet. You can enter your store now and connect once they are.</Message>}
      <form className="tv-shop__form" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
        <Field label="Store address" placeholder="yourstore.com" value={shop} onChange={(e) => setShop(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} error={error || undefined} help={error ? undefined : "The address you visit your store at. Your myshopify.com address works too."} />
        <Button type="submit" variant="primary" disabled={busy || !status.available} icon={<ShoppingBag size={16} aria-hidden />}>{busy ? "Opening Shopify…" : "Connect with Shopify"}</Button>
      </form>
    </div>
  </Card>;
}

function Connected({ status, onDisconnected }: { status: Status; onDisconnected: (s: Status) => void }) {
  const [days, setDays] = useState<Days>("30");
  const [data, setData] = useState<Kpis>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function load(refresh = false) {
    setBusy(true);
    try { setData(await api<Kpis>(`/api/admin/shopify/kpis?days=${days}${refresh ? "&refresh=1" : ""}`)); setError(""); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, [days]);
  async function disconnect() {
    if (!window.confirm(`Disconnect ${status.shopName || status.shop}? Tenvo stops reading your store. You can connect again any time.`)) return;
    try { onDisconnected(await api<Status>("/api/admin/shopify/disconnect", { method: "POST" })); } catch (e) { setError(errorText(e)); }
  }
  const currency = data?.currency || status.currency || "USD";
  const max = Math.max(1, ...(data?.daily.map((d) => d.sales) ?? [1]));

  return <>
    <div className="tv-shop__head">
      <div className="tv-shop__store">
        <span className="tv-label">{status.shopName || status.shop}</span>
        <span className="tv-meta tv-faint">{status.shop}{data ? ` · Updated ${new Date(data.fetchedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` : ""}</span>
      </div>
      <div className="tv-shop__actions">
        <Segmented label="Time range" value={days} onChange={setDays} options={[{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "60", label: "60 days" }]} />
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void load(true)} icon={<RefreshCw size={16} aria-hidden />}>Refresh</Button>
      </div>
    </div>
    {error && <Message>{data ? `Couldn't refresh just now. Showing the last numbers. ${error}` : error}</Message>}
    {!data && !error && <LoadingRows label="Loading store numbers" />}
    {data && <>
      <div className="tv-today__stats">
        <StatTile label="Sales" value={<Money cents={cents(data.sales)} currency={currency} large />} note={`Last ${data.days} days, before refunds`} />
        <StatTile label="Orders" value={data.orders} note={data.refundedOrders ? `${data.refundedOrders} refunded` : "No refunds"} />
        <StatTile label="Average order" value={<Money cents={cents(data.averageOrder)} currency={currency} large />} note="Sales ÷ orders" />
        <StatTile label="Items sold" value={data.units} note={data.productCount != null ? `${data.productCount} products in store` : undefined} />
      </div>
      {data.truncated && <Message tone="ok">This store has a lot of orders. Numbers cover the most recent 2,500 in this range.</Message>}
      <Card title="Daily sales">
        {data.orders === 0
          ? <EmptyState icon={<ShoppingBag size={24} aria-hidden />} title="No orders in this range" body="Orders from your Shopify store show up here." />
          : <div className="tv-shop__chart" role="img" aria-label={`Daily sales for the last ${data.days} days`}>
              {data.daily.map((d) => <div key={d.date} className="tv-shop__bar" title={`${day(d.date)}: ${new Intl.NumberFormat("en-US", { style: "currency", currency }).format(d.sales)}, ${d.orders} orders`}>
                <span style={{ height: `${Math.max(d.sales > 0 ? 3 : 0, (d.sales / max) * 100)}%` }} />
              </div>)}
              <div className="tv-shop__axis tv-meta tv-faint"><span>{day(data.daily[0]?.date ?? data.since)}</span><span>Today</span></div>
            </div>}
      </Card>
      <div className="tv-today__grid">
        <Card title="Best sellers">
          {data.topProducts.length === 0
            ? <EmptyState title="Nothing sold yet" body="Your top products show up here." />
            : <ul className="tv-rows">{data.topProducts.map((p) => <li key={p.title} className="tv-rowstatic">
                <span className="tv-rowbtn__main"><span className="tv-label">{p.title}</span><span className="tv-meta tv-faint">{p.units} sold</span></span>
                <Money cents={cents(p.sales)} currency={currency} />
              </li>)}</ul>}
        </Card>
        <Card title="Recent orders">
          {data.recentOrders.length === 0
            ? <EmptyState title="No orders yet" body="New orders show up here." />
            : <ul className="tv-rows">{data.recentOrders.map((o) => <li key={o.name} className="tv-rowstatic">
                <span className="tv-rowbtn__main"><span className="tv-label">{o.name}</span><span className="tv-meta tv-faint">{day(o.createdAt)}</span></span>
                <span className="tv-shop__order-end">{o.status === "PAID" ? <Badge tone="success">Paid</Badge> : <Badge>{statusWord(o.status)}</Badge>}<Money cents={cents(o.total)} currency={currency} /></span>
              </li>)}</ul>}
        </Card>
      </div>
    </>}
    <div className="tv-shop__footer">
      <Button size="sm" variant="ghost" onClick={() => void disconnect()}>Disconnect store</Button>
    </div>
  </>;
}
