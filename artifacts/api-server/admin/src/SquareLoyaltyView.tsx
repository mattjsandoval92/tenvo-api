import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownUp, Clock3, RefreshCw, Search, ShieldCheck } from "lucide-react";
import { api } from "./api";
import type { SquareState } from "./SquarePanel";

type SquareLoyaltySnapshot = {
  syncedAt: string;
  eventCursor: string;
  channelToken: string;
  customer: { name: string | null; profileStatus: string; phoneLastFour: string };
  account: { balance: number; lifetimePoints: number | null; expiringPointDeadlines: Array<{ expiresAt: string | null; points: number | null }> };
  program: {
    status: string;
    locationIds: string[];
    selectedLocations: Array<{ id: string; name: string }>;
    accrualRules: Array<Record<string, any>>;
    rewardTiers: Array<{ id: string; name: string; points: number | null; definitionStatus: string; definition: Record<string, any> | null; legacyDefinition: Record<string, any> | null }>;
    promotions: Array<{ id: string; name: string; status: string; incentive: Record<string, any> | null; availableTime: { startAt: string | null; startDate: string | null; endAt: string | null; endDate: string | null; timePeriods: string[] } | null; minimumSpendAmountMoney: { amount: number; currency: string } | null }>;
    promotionsStatus: string;
    terminology: Record<string, any> | null;
    expirationPolicy: string | Record<string, any> | null;
  };
  availableRewards: Array<{ id: string; tierId: string | null; points: number | null; status: string; createdAt: string | null; redeemedAt: string | null; orderId: string | null }>;
  rewardHistory: Array<{ id: string; tierId: string | null; points: number | null; status: string; createdAt: string | null; redeemedAt: string | null; orderId: string | null }>;
  activity: Array<{ id: string; type: string; createdAt: string | null; points: number | null; locationId: string | null; orderId: string | null }>;
  activityHasMore: boolean;
  purchases: {
    status: string;
    orders: Array<{ id: string; createdAt: string | null; state: string; locationId: string; locationName: string | null; totalMoney: { amount: number; currency: string } | null; items: Array<{ name: string; quantity: string | null; totalMoney: { amount: number; currency: string } | null }> }>;
  };
  notes: string[];
};

type Props = { env: "sandbox" | "production"; state: SquareState };
type LiveStatus = "idle" | "connecting" | "connected" | "reconnecting";

function dateLabel(value: string | null | undefined) {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not available" : date.toLocaleString();
}
function moneyLabel(value: { amount: number; currency: string } | null) {
  if (!value) return "Amount unavailable";
  const currency = /^[A-Z]{3}$/.test(value.currency) ? value.currency : "USD";
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value.amount / 100);
}
function ruleLabel(rule: Record<string, any>) {
  const type = String(rule.accrualType ?? "UNKNOWN").replaceAll("_", " ").toLowerCase();
  const points = Number.isSafeInteger(rule.points) ? rule.points : "Unknown";
  if (rule.accrualType === "SPEND" && rule.spendData?.amountMoney)
    return `${points} point${points === 1 ? "" : "s"} per ${moneyLabel(rule.spendData.amountMoney)} spent`;
  if (rule.accrualType === "VISIT")
    return `${points} point${points === 1 ? "" : "s"} per visit${rule.visitData?.minimumAmountMoney ? ` · minimum ${moneyLabel(rule.visitData.minimumAmountMoney)}` : ""}`;
  if (rule.accrualType === "ITEM_VARIATION")
    return `${points} point${points === 1 ? "" : "s"} for ${rule.targetName ?? rule.itemVariationData?.itemVariationId ?? "an eligible item"}`;
  if (rule.accrualType === "CATEGORY")
    return `${points} point${points === 1 ? "" : "s"} for ${rule.targetName ?? "an eligible category"}`;
  return `${points} point${points === 1 ? "" : "s"} · ${type}`;
}
function rewardLabel(tier: SquareLoyaltySnapshot["program"]["rewardTiers"][number]) {
  const detail = tier.definition;
  if (detail?.discountType === "FIXED_PERCENTAGE" && detail.percentage)
    return `${detail.percentage}% off${detail.maximumAmountMoney ? ` · up to ${moneyLabel(detail.maximumAmountMoney)}` : ""}`;
  if (detail?.discountType === "FIXED_AMOUNT" && detail.amountMoney)
    return `${moneyLabel(detail.amountMoney)} off`;
  const legacy = tier.legacyDefinition;
  if (legacy?.discountType === "FIXED_PERCENTAGE" && legacy.percentageDiscount)
    return `${legacy.percentageDiscount}% off`;
  if (legacy?.discountType === "FIXED_AMOUNT" && legacy.fixedDiscountMoney)
    return `${moneyLabel(legacy.fixedDiscountMoney)} off`;
  return tier.definitionStatus === "permission_missing" ? "Discount details need ITEMS_READ" : "Use Square for discount details";
}
const eventLabel = (type: string) => ({
  ACCUMULATE_POINTS: "Points earned",
  ACCUMULATE_PROMOTION_POINTS: "Promotion points earned",
  REDEEM_REWARD: "Reward redeemed",
  CREATE_REWARD: "Reward issued",
  DELETE_REWARD: "Reward removed",
  ADJUST_POINTS: "Points adjusted in Square",
  EXPIRE_POINTS: "Points expired",
  OTHER: "Square loyalty activity",
}[type] ?? type.replaceAll("_", " ").toLowerCase());
function promotionSchedule(promotion: SquareLoyaltySnapshot["program"]["promotions"][number]) {
  const time = promotion.availableTime;
  const start = time?.startAt ?? time?.startDate;
  const end = time?.endAt ?? time?.endDate;
  if (typeof start === "string" || typeof end === "string")
    return `${typeof start === "string" ? dateLabel(start) : "No start date"} – ${typeof end === "string" ? dateLabel(end) : "No end date"}`;
  if (Array.isArray(time?.timePeriods) && time.timePeriods.length)
    return `${time.timePeriods.length} Square time period${time.timePeriods.length === 1 ? "" : "s"}`;
  return "Schedule managed in Square";
}

export function SquareLoyaltyView({ env, state }: Props) {
  const [phone, setPhone] = useState("");
  const [searchedPhone, setSearchedPhone] = useState("");
  const [snapshot, setSnapshot] = useState<SquareLoyaltySnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [liveStatus, setLiveStatus] = useState<LiveStatus>("idle");
  const [syncNotice, setSyncNotice] = useState("");
  const [lastRelevantEventAt, setLastRelevantEventAt] = useState(state.webhook.lastReceivedAt);
  const [clockNow, setClockNow] = useState(Date.now());
  const requestId = useRef(0);
  const lastSync = useRef(0);
  const lastEventId = useRef("0");
  const base = `/api/admin/integrations/square/${env}/loyalty/lookup`;
  const eventsBase = `/api/admin/integrations/square/${env}/loyalty/events`;

  const load = useCallback(async (number: string, quiet = false) => {
    const id = ++requestId.current;
    if (!quiet || !snapshot) setBusy(true);
    setError("");
    try {
      const result = await api<SquareLoyaltySnapshot>(base, {
        method: "POST",
        body: JSON.stringify({ phone: number }),
      });
      if (id !== requestId.current) return;
      setSnapshot(result);
      setSearchedPhone(number);
      lastSync.current = Date.now();
      setSyncNotice("");
      if (result.eventCursor && BigInt(result.eventCursor) > BigInt(lastEventId.current))
        lastEventId.current = result.eventCursor;
    } catch (cause) {
      if (id !== requestId.current) return;
      setError(cause instanceof Error ? cause.message : "Square loyalty data could not be refreshed.");
      setSyncNotice("Showing the last successful Square read. Refresh again when Square is available.");
    } finally {
      if (id === requestId.current) setBusy(false);
    }
  }, [base, snapshot]);

  useEffect(() => {
    requestId.current += 1;
    setPhone("");
    setSearchedPhone("");
    setSnapshot(null);
    setError("");
    setSyncNotice("");
    setLiveStatus("idle");
    setLastRelevantEventAt(state.webhook.lastReceivedAt);
    setClockNow(Date.now());
    lastEventId.current = "0";
  }, [env, state.merchant?.id, state.webhook.lastReceivedAt]);

  useEffect(() => {
    if (!searchedPhone) return;
    const refreshOnReturn = () => {
      if (document.visibilityState === "visible" && Date.now() - lastSync.current > 30_000)
        void load(searchedPhone, true);
    };
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => {
      document.removeEventListener("visibilitychange", refreshOnReturn);
    };
  }, [load, searchedPhone]);

  useEffect(() => {
    if (!searchedPhone) return;
    const timer = window.setInterval(() => setClockNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [searchedPhone]);

  const liveAvailable = state.webhook.configured
    && liveStatus === "connected"
    && !!lastRelevantEventAt
    && clockNow - Date.parse(lastRelevantEventAt) < 5 * 60 * 1000;

  useEffect(() => {
    if (!searchedPhone || !snapshot?.channelToken) return;
    if (!state.webhook.configured || state.webhook.status === "storage_unavailable") {
      setLiveStatus("reconnecting");
      return;
    }
    const query = new URLSearchParams({
      after: snapshot.eventCursor || "0",
      channel: snapshot.channelToken,
    });
    const source = new EventSource(`${eventsBase}?${query.toString()}`, { withCredentials: true });
    setLiveStatus("connecting");
    const handleChange = (event: Event) => {
      const message = event as MessageEvent<string>;
      try {
        const data = JSON.parse(message.data) as { cursor?: string };
        const cursor = data.cursor ?? message.lastEventId;
        if (cursor && /^\d+$/.test(cursor) && BigInt(cursor) <= BigInt(lastEventId.current)) return;
        if (cursor && /^\d+$/.test(cursor)) lastEventId.current = cursor;
        setLastRelevantEventAt(new Date().toISOString());
        setSyncNotice("Square confirmed a loyalty update. Reading the latest balance from Square…");
        void load(searchedPhone, true);
      } catch {
        setLiveStatus("reconnecting");
      }
    };
    source.onopen = () => setLiveStatus("connected");
    source.onerror = () => setLiveStatus("reconnecting");
    source.addEventListener("square.loyalty.changed", handleChange);
    return () => {
      source.removeEventListener("square.loyalty.changed", handleChange);
      source.close();
      setLiveStatus("idle");
    };
  }, [eventsBase, load, searchedPhone, snapshot?.channelToken, snapshot?.eventCursor, state.webhook.configured, state.webhook.status]);

  useEffect(() => {
    if (!searchedPhone || liveAvailable) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(searchedPhone, true);
    }, 120_000);
    return () => window.clearInterval(timer);
  }, [liveAvailable, load, searchedPhone]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = phone.trim();
    if (!value) {
      setError("Enter the phone number the customer uses in the Tenvo app.");
      return;
    }
    requestId.current += 1;
    setSnapshot(null);
    setSearchedPhone("");
    setSyncNotice("");
    setLiveStatus("connecting");
    await load(value);
  }

  const selectedLocationText = snapshot?.program.selectedLocations.map((location) => location.name).join(", ");
  const issuedTierName = (tierId: string | null) =>
    snapshot?.program.rewardTiers.find((tier) => tier.id === tierId)?.name ?? "Square reward";
  const orders = new Map(snapshot?.purchases.orders.map((order) => [order.id, order]) ?? []);

  return (
    <section className="sq-loyalty card" data-testid="panel-square-loyalty">
      <div className="sq-loyalty-heading">
        <div>
          <p className="eyebrow">SQUARE · LIVE LOYALTY</p>
          <h2>Customer loyalty lookup</h2>
          <p className="muted">Find the Square Loyalty account using the same phone number the customer uses in the Tenvo app.</p>
        </div>
        {snapshot && (
          <button type="button" onClick={() => void load(searchedPhone)} disabled={busy} data-testid="button-square-loyalty-refresh">
            <RefreshCw size={15} aria-hidden="true" />{busy ? "Refreshing…" : "Refresh from Square"}
          </button>
        )}
      </div>

      <div className={`sq-live-banner ${env === "production" ? "sq-live" : "sq-test"}`} data-testid="text-square-loyalty-environment">
        {env === "production" ? "Production · live seller data · read only" : "Sandbox · test seller data · read only"}
      </div>
      <div className="sq-callout sq-info">
        <ShieldCheck size={18} aria-hidden="true" />
        <span>Square controls earning rules, balances, and redemption. This panel never awards points or redeems rewards; use Square at the register.</span>
      </div>

      <form className="sq-lookup-form" onSubmit={submit}>
        <label htmlFor="sq-customer-phone">Customer phone number</label>
        <div>
          <input id="sq-customer-phone" type="tel" inputMode="tel" autoComplete="tel" value={phone}
            onChange={(event) => { requestId.current += 1; setBusy(false); setError(""); setPhone(event.target.value); setSnapshot(null); setSearchedPhone(""); }}
            placeholder="(555) 555-0123" maxLength={32} data-testid="input-square-customer-phone" />
          <button type="submit" className="primary" disabled={busy || !phone.trim()} data-testid="button-square-customer-lookup">
            <Search size={15} aria-hidden="true" />{busy ? "Looking up…" : "Look up"}
          </button>
        </div>
      </form>

      {error && (
        <div className="sq-callout sq-bad" role="alert" data-testid="text-square-loyalty-error">
          <span>{error}{snapshot ? ` Showing the last successful sync from ${dateLabel(snapshot.syncedAt)}.` : ""}</span>
        </div>
      )}

      {busy && !snapshot && <div className="sq-live-skeleton" aria-busy="true" aria-label="Loading Square loyalty data"><i /><i /><i /></div>}

      {snapshot && (
        <>
          <div className="sq-live-sync" data-testid="text-square-loyalty-sync">
            <span><Clock3 size={15} aria-hidden="true" /> Last successful sync: <strong>{dateLabel(snapshot.syncedAt)}</strong></span>
            <span>Selected location: <strong>{selectedLocationText || "Not available"}</strong></span>
          </div>
          <div className="sq-callout sq-info sq-live-connection" role="status" data-testid="text-square-loyalty-live-status">
            <span>
              {!state.webhook.configured ? "Square webhook verification is not configured; manual refresh and a two-minute foreground fallback are available."
                : liveAvailable ? "Live Square updates connected."
                  : liveStatus === "connected" ? "Listening for Square updates; fallback refresh is active until a recent verified delivery arrives."
                    : liveStatus === "reconnecting" ? "Live updates are reconnecting; a two-minute foreground refresh is active."
                      : "Connecting to Square updates; a two-minute foreground refresh is available if live delivery is unavailable."}
            </span>
            {syncNotice && <span data-testid="text-square-loyalty-sync-notice">{syncNotice}</span>}
          </div>

          <div className="sq-live-summary">
            <div className="sq-live-stat">
              <span>Customer</span>
              <strong data-testid="text-square-loyalty-customer">{snapshot.customer.name ?? `Phone ending ${snapshot.customer.phoneLastFour}`}</strong>
              {snapshot.customer.profileStatus !== "available" && <small>Square customer profile: {snapshot.customer.profileStatus.replaceAll("_", " ")}</small>}
            </div>
            <div className="sq-live-stat">
              <span>Square points balance</span>
              <strong data-testid="text-square-loyalty-balance">{snapshot.account.balance.toLocaleString()}</strong>
              {snapshot.account.lifetimePoints !== null && <small>Lifetime earned: {snapshot.account.lifetimePoints.toLocaleString()}</small>}
              {snapshot.account.expiringPointDeadlines.length > 0 && snapshot.account.expiringPointDeadlines[0].points !== null && (
                <small>Next expiry: {snapshot.account.expiringPointDeadlines[0].points} points · {dateLabel(snapshot.account.expiringPointDeadlines[0].expiresAt)}</small>
              )}
            </div>
            <div className="sq-live-stat">
              <span>Program status</span>
              <strong data-testid="text-square-loyalty-program-status">{snapshot.program.status.replaceAll("_", " ")}</strong>
              <small>Square program · {snapshot.program.locationIds.length} participating location(s)</small>
            </div>
          </div>

          <div className="sq-live-grid">
            <div className="sq-live-section" data-testid="section-square-earning-rules">
              <h3>Square earning rules</h3>
              {snapshot.program.accrualRules.length ? (
                <ul className="sq-live-list">{snapshot.program.accrualRules.map((rule, index) => <li key={`${rule.accrualType}-${index}`}>{ruleLabel(rule)}</li>)}</ul>
              ) : <p className="muted">No base earning rules were returned.</p>}
              <h4>Active and scheduled promotions</h4>
              {snapshot.program.promotionsStatus !== "available" ? (
                <p className="muted">Square promotion schedule could not be loaded ({snapshot.program.promotionsStatus.replaceAll("_", " ")}).</p>
              ) : snapshot.program.promotions.length ? (
                <>
                  <ul className="sq-live-list">{snapshot.program.promotions.map((promotion) => (
                    <li key={promotion.id}><strong>{promotion.name}</strong>
                      <small>{promotion.status.toLowerCase()} · {promotion.incentive?.points ?? promotion.incentive?.multiplier ?? "Promotion"} points incentive</small>
                      <small>{promotionSchedule(promotion)}{promotion.minimumSpendAmountMoney ? ` · Minimum spend ${moneyLabel(promotion.minimumSpendAmountMoney)}` : ""}</small>
                    </li>
                  ))}</ul>
                </>
              ) : <p className="muted">No active or scheduled Square promotions were returned.</p>}
              {snapshot.program.expirationPolicy && <p className="muted">Point expiration policy: {typeof snapshot.program.expirationPolicy === "string" ? snapshot.program.expirationPolicy.replaceAll("_", " ").toLowerCase() : "see Square program settings"}.</p>}
            </div>

            <div className="sq-live-section" data-testid="section-square-reward-choices">
              <h3>Square reward choices</h3>
              {snapshot.program.rewardTiers.length ? (
                <ul className="sq-live-list">{snapshot.program.rewardTiers.map((tier) => (
                  <li key={tier.id} data-testid={`row-square-reward-tier-${tier.id}`}>
                    <span><strong>{tier.name}</strong><small>{rewardLabel(tier)}</small></span>
                    <b>{tier.points ?? "—"} pts</b>
                  </li>
                ))}</ul>
              ) : <p className="muted">No reward tiers were returned.</p>}
              <h4>Ready to redeem in Square</h4>
              {snapshot.availableRewards.length ? (
                <ul className="sq-live-list">{snapshot.availableRewards.map((reward) => (
                  <li key={reward.id}><span><strong>{issuedTierName(reward.tierId)}</strong><small>Square status: {reward.status}</small></span><b>{reward.points ?? "—"} pts</b></li>
                ))}</ul>
              ) : <p className="muted">Square reports no issued rewards ready to redeem.</p>}
              {snapshot.rewardHistory.length > 0 && (
                <>
                  <h4>Recent reward records</h4>
                  <ul className="sq-live-list">{snapshot.rewardHistory.slice(0, 8).map((reward) => (
                    <li key={reward.id}><span><strong>{issuedTierName(reward.tierId)}</strong><small>{reward.status.toLowerCase()} · {dateLabel(reward.createdAt)}</small></span><b>{reward.points ?? "—"} pts</b></li>
                  ))}</ul>
                </>
              )}
            </div>
          </div>

          <div className="sq-live-section" data-testid="section-square-activity">
            <div className="sq-live-section-heading"><div><h3>Earning and redemption history</h3><p className="muted">Recent Square ledger activity for the selected location.</p></div><ArrowDownUp size={18} aria-hidden="true" /></div>
            {snapshot.activity.length ? (
              <ul className="sq-live-activity">{snapshot.activity.map((event) => {
                const order = event.orderId ? orders.get(event.orderId) : undefined;
                return <li key={event.id} data-testid={`row-square-activity-${event.id}`}>
                  <div><strong>{eventLabel(event.type)}</strong><small>{dateLabel(event.createdAt)} · {event.locationId ? "Square location activity" : "Location not reported"}</small>
                    {order && <small>Linked order · {moneyLabel(order.totalMoney)} · {order.state.toLowerCase()}</small>}
                  </div>
                  <b>{event.points === null ? "Points unavailable" : `${event.points > 0 ? "+" : ""}${event.points} pts`}</b>
                </li>;
              })}</ul>
            ) : <p className="muted">No Square loyalty events were returned for the selected location.</p>}
            {snapshot.activityHasMore && <p className="muted">Showing the latest matching activity. Refresh to load the current Square ledger.</p>}
          </div>

          <div className="sq-live-section" data-testid="section-square-linked-purchases">
            <h3>Linked purchases</h3>
            {snapshot.purchases.status === "permission_missing" ? (
              <p className="sq-callout sq-warn">Square order read permission is missing. Loyalty activity remains available.</p>
            ) : snapshot.purchases.status === "partial" ? (
              <p className="sq-callout sq-warn">Some linked orders could not be read. Refresh or check the Square connection permissions.</p>
            ) : snapshot.purchases.orders.length ? (
              <ul className="sq-live-purchases">{snapshot.purchases.orders.map((order) => (
                <li key={order.id} data-testid={`row-square-purchase-${order.id}`}>
                  <div><strong>{moneyLabel(order.totalMoney)} · {order.state.toLowerCase()}</strong><small>{dateLabel(order.createdAt)} · {order.locationName ?? "Selected Square location"}</small>
                    {order.items.length > 0 && <small>{order.items.map((item) => `${item.quantity ? `${item.quantity} × ` : ""}${item.name}`).join(", ")}</small>}
                  </div>
                  <span>Square order</span>
                </li>
              ))}</ul>
            ) : <p className="muted">No linked orders were returned in the recent loyalty activity.</p>}
            <p className="muted">Payment and refund status are not shown: this Square connection does not include PAYMENTS_READ.</p>
          </div>

          <div className="sq-pilot-checklist" data-testid="section-square-pilot-checklist">
            <h3>Owner pilot checklist</h3>
            <ol>
              <li>Find the customer by the phone number they use in the Tenvo app.</li>
              <li>After payment, confirm Square POS awarded points before comparing the app and dashboard balances.</li>
              <li>Redeem at the register through <strong>Square Restaurants Actions &gt; Rewards</strong>, not in Tenvo.</li>
              <li>Wait for the Square webhook update and compare the refreshed balance; use the fallback refresh if live delivery is unavailable.</li>
              <li>For a refund, process it only in Square and verify any Square-recorded loyalty adjustment. Tenvo does not issue or reverse points.</li>
            </ol>
          </div>
          <div className="sq-scope-notes" data-testid="section-square-loyalty-notes">
            {snapshot.notes.map((note, index) => <p key={index}>{note}</p>)}
          </div>
        </>
      )}
    </section>
  );
}
