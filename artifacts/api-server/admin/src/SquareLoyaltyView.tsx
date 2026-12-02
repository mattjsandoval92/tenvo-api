import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowDownUp, Check, Clock3, RefreshCw, Search, ShieldCheck, UserRound } from "lucide-react";
import { api } from "./api";
import type { SquareState } from "./SquarePanel";

type LoyaltyMember = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  phoneVerified: boolean;
  status: string;
  memberSince: string | null;
  membership: { tier: string; status: string; currentPeriodEnd: string | null } | null;
};
type MemberSearchResponse = { results: LoyaltyMember[]; truncated: boolean };

type SquareLoyaltySnapshot = {
  syncedAt: string;
  freshness?: "live" | "cached" | "stale";
  dataStatus?: "complete" | "partial";
  eventCursor: string;
  channelToken: string;
  customer: { name: string | null; profileStatus: string; phoneLastFour: string };
  account: { balance: number; lifetimePoints: number | null; expiringPointDeadlines: Array<{ expiresAt: string | null; points: number | null }> };
  program: {
    status: string | null;
    locationIds: string[];
    selectedLocations: Array<{ id: string; name: string | null }>;
    detailsStatus?: "available" | "stale" | "temporarily_unavailable";
    detailsSyncedAt?: string | null;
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
  activityStatus?: "available" | "temporarily_unavailable";
  rewardsStatus?: "available" | "temporarily_unavailable";
  retryAfterSeconds?: number | null;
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
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<LoyaltyMember[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [searchDone, setSearchDone] = useState(false);
  const [searching, setSearching] = useState(false);
  const [selectedMember, setSelectedMember] = useState<LoyaltyMember | null>(null);
  const [searchedMemberId, setSearchedMemberId] = useState("");
  const [snapshot, setSnapshot] = useState<SquareLoyaltySnapshot | null>(null);
  const [error, setError] = useState("");
  const [searchError, setSearchError] = useState("");
  const [busy, setBusy] = useState(false);
  const [liveStatus, setLiveStatus] = useState<LiveStatus>("idle");
  const [syncNotice, setSyncNotice] = useState("");
  const [lastSessionEventAt, setLastSessionEventAt] = useState<string | null>(null);
  const [lastSuccessfulRefreshAt, setLastSuccessfulRefreshAt] = useState<string | null>(null);
  const [clockNow, setClockNow] = useState(Date.now());
  const requestId = useRef(0);
  const searchId = useRef(0);
  const lastSync = useRef(0);
  const lastEventId = useRef("0");
  const base = `/api/admin/integrations/square/${env}/loyalty/lookup`;
  const searchBase = `/api/admin/integrations/square/${env}/loyalty/member-search`;
  const eventsBase = `/api/admin/integrations/square/${env}/loyalty/events`;

  const load = useCallback(async (memberId: string, quiet = false) => {
    const id = ++requestId.current;
    if (!quiet || !snapshot) setBusy(true);
    setError("");
    try {
      const result = await api<SquareLoyaltySnapshot>(base, {
        method: "POST",
        body: JSON.stringify({ memberId }),
      });
      if (id !== requestId.current) return;
      setSnapshot(result);
      setSearchedMemberId(memberId);
      lastSync.current = Date.now();
      setLastSuccessfulRefreshAt(result.syncedAt);
      setSyncNotice("");
      if (result.eventCursor && BigInt(result.eventCursor) > BigInt(lastEventId.current))
        lastEventId.current = result.eventCursor;
    } catch (cause) {
      if (id !== requestId.current) return;
      setError(cause instanceof Error ? cause.message : "Square loyalty data could not be refreshed.");
      setSyncNotice(snapshot ? "Showing the last successful Square read. Refresh again when Square is available." : "");
    } finally {
      if (id === requestId.current) setBusy(false);
    }
  }, [base, snapshot]);

  useEffect(() => {
    requestId.current += 1;
    searchId.current += 1;
    setQuery("");
    setCandidates([]);
    setTruncated(false);
    setSearchDone(false);
    setSearching(false);
    setSelectedMember(null);
    setSearchedMemberId("");
    setSnapshot(null);
    setError("");
    setSearchError("");
    setSyncNotice("");
    setLiveStatus("idle");
    setLastSessionEventAt(null);
    setLastSuccessfulRefreshAt(null);
    setClockNow(Date.now());
    lastEventId.current = "0";
  }, [env, state.merchant?.id, state.webhook.lastReceivedAt]);

  useEffect(() => {
    if (!searchedMemberId) return;
    const refreshOnReturn = () => {
      if (document.visibilityState === "visible" && Date.now() - lastSync.current > 30_000)
        void load(searchedMemberId, true);
    };
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => {
      document.removeEventListener("visibilitychange", refreshOnReturn);
    };
  }, [load, searchedMemberId]);

  useEffect(() => {
    if (!searchedMemberId) return;
    const timer = window.setInterval(() => setClockNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [searchedMemberId]);

  const liveAvailable = state.webhook.configured
    && liveStatus === "connected"
    && !!lastSessionEventAt
    && clockNow - Date.parse(lastSessionEventAt) < 5 * 60 * 1000;

  useEffect(() => {
    if (!searchedMemberId || !snapshot?.channelToken) return;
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
        setLastSessionEventAt(new Date().toISOString());
        setSyncNotice("Square confirmed a loyalty update. Reading the latest balance from Square…");
        void load(searchedMemberId, true);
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
  }, [eventsBase, load, searchedMemberId, snapshot?.channelToken, snapshot?.eventCursor, state.webhook.configured, state.webhook.status]);

  useEffect(() => {
    if (!searchedMemberId || liveAvailable) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(searchedMemberId, true);
    }, 120_000);
    return () => window.clearInterval(timer);
  }, [liveAvailable, load, searchedMemberId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = query.trim();
    if (!value) {
      setSearchError("Enter a name, email, or phone number to find the local member.");
      return;
    }
    const id = ++searchId.current;
    requestId.current += 1;
    setSearching(true);
    setSearchDone(false);
    setSearchError("");
    setError("");
    setCandidates([]);
    setTruncated(false);
    setSelectedMember(null);
    setSnapshot(null);
    setSearchedMemberId("");
    setSyncNotice("");
    setLastSuccessfulRefreshAt(null);
    setLiveStatus("idle");
    try {
      const result = await api<MemberSearchResponse>(searchBase, {
        method: "POST",
        body: JSON.stringify({ query: value }),
      });
      if (id !== searchId.current) return;
      setCandidates(result.results);
      setTruncated(result.truncated);
      setSearchDone(true);
    } catch (cause) {
      if (id !== searchId.current) return;
      setSearchError(cause instanceof Error ? cause.message : "Member search is unavailable.");
    } finally {
      if (id === searchId.current) setSearching(false);
    }
  }

  function chooseMember(member: LoyaltyMember) {
    requestId.current += 1;
    setSelectedMember(member);
    setSnapshot(null);
    setSearchedMemberId("");
    setError("");
    setSyncNotice("");
    setLastSuccessfulRefreshAt(null);
    setLiveStatus("idle");
  }

  function loadSelectedMember() {
    if (!selectedMember?.phone || !selectedMember.phoneVerified) return;
    setError("");
    setLiveStatus("connecting");
    void load(selectedMember.id);
  }

  const selectedLocationText = snapshot?.program.selectedLocations.map((location) => location.name).filter(Boolean).join(", ");
  const programDetailsMissing = snapshot?.program.detailsStatus === "temporarily_unavailable";
  const issuedTierName = (tierId: string | null) =>
    snapshot?.program.rewardTiers.find((tier) => tier.id === tierId)?.name ?? "Square reward";
  const orders = new Map(snapshot?.purchases.orders.map((order) => [order.id, order]) ?? []);
  const nextReward = useMemo(() => {
    if (!snapshot || !Number.isFinite(snapshot.account.balance)) return null;
    return [...snapshot.program.rewardTiers]
      .filter((tier) => typeof tier.points === "number" && Number.isFinite(tier.points) && tier.points > snapshot.account.balance)
      .sort((a, b) => (a.points ?? 0) - (b.points ?? 0))[0] ?? null;
  }, [snapshot]);
  const rewardProgress = snapshot && nextReward && typeof nextReward.points === "number"
    ? Math.max(0, Math.min(100, (snapshot.account.balance / nextReward.points) * 100))
    : null;
  const hasReachableReward = !!snapshot && snapshot.program.rewardTiers.some(
    (tier) => typeof tier.points === "number" && Number.isFinite(tier.points),
  );
  const pollingActive = !!searchedMemberId && !liveAvailable;

  return (
    <section className="sq-loyalty card" data-testid="panel-square-loyalty">
      <div className="sq-loyalty-heading">
        <div>
          <p className="eyebrow">SQUARE · LIVE LOYALTY</p>
          <h2>Customer loyalty lookup</h2>
          <p className="muted">Find the exact Tenvo member first. Square is queried by phone only after you select that member.</p>
        </div>
        {snapshot && (
          <button type="button" onClick={() => void load(searchedMemberId)} disabled={busy} data-testid="button-square-loyalty-refresh">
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
      {state.missingPermissions.length > 0 && (
        <div className="sq-callout sq-warn" role="status" data-testid="text-square-loyalty-permissions">
          <span>Square connection permissions are incomplete: {state.missingPermissions.join(", ")}. Some account details may be unavailable.</span>
        </div>
      )}

      <form className="sq-lookup-form" onSubmit={submit}>
        <label htmlFor="sq-member-query">Search Tenvo members</label>
        <div>
          <input id="sq-member-query" type="search" autoComplete="off" value={query}
            onChange={(event) => {
              searchId.current += 1;
              requestId.current += 1;
              setSearching(false);
              setSearchError("");
              setSearchDone(false);
              setCandidates([]);
              setSelectedMember(null);
              setSnapshot(null);
              setSearchedMemberId("");
              setError("");
              setQuery(event.target.value);
            }}
            placeholder="Name, email, or phone" maxLength={160} aria-describedby="sq-member-search-hint" data-testid="input-square-customer-phone" />
          <button type="submit" className="primary" disabled={searching || !query.trim()} data-testid="button-square-customer-lookup">
            <Search size={15} aria-hidden="true" />{searching ? "Searching members…" : "Find members"}
          </button>
        </div>
        <small id="sq-member-search-hint">Search is limited to Tenvo member records. No Square name or email lookup is performed.</small>
      </form>

      {searchError && (
        <div className="sq-callout sq-bad" role="alert" data-testid="text-square-member-search-error">
          <span>{searchError}</span>
        </div>
      )}

      {searching && <div className="sq-live-skeleton sq-member-skeleton" aria-busy="true" aria-label="Searching Tenvo members"><i /><i /></div>}

      {searchDone && (
        <div className="sq-member-results" aria-live="polite" data-testid="section-square-member-results">
          <div className="sq-member-results-heading">
            <div><h3>Matching Tenvo members</h3><p className="muted">Select the person whose account you intend to review.</p></div>
            <span>{candidates.length} {candidates.length === 1 ? "match" : "matches"}</span>
          </div>
          {candidates.length ? (
            <ul className="sq-member-candidates">
              {candidates.map((member) => {
                const isSelected = selectedMember?.id === member.id;
                return (
                  <li key={member.id}>
                    <button type="button" className={`sq-member-candidate ${isSelected ? "selected" : ""}`}
                      onClick={() => chooseMember(member)} aria-pressed={isSelected}
                      data-testid={`button-square-member-select-${member.id}`}>
                      <span className="sq-member-avatar" aria-hidden="true"><UserRound size={17} /></span>
                      <span className="sq-member-identity">
                        <strong>{member.name}</strong>
                        <small>{member.email ?? "No email on file"}</small>
                        <small>{member.phone ?? "No phone on file"} · {member.phoneVerified ? "Phone verified" : "Phone not verified"}</small>
                      </span>
                      <span className="sq-member-pick">{isSelected ? <><Check size={15} aria-hidden="true" /> Selected</> : "Select member"}</span>
                    </button>
                    <span className="sq-member-status">{member.status.replaceAll("_", " ")}</span>
                  </li>
                );
              })}
            </ul>
          ) : <p className="sq-member-empty">No Tenvo members matched this search. Try a different name, email, or phone.</p>}
          {truncated && <p className="sq-member-truncated">More matches exist than are shown. Refine the search before choosing.</p>}
        </div>
      )}

      {selectedMember && (
        <div className="sq-selected-member" data-testid="section-square-selected-member">
          <div className="sq-selected-member-heading">
            <div><span className="sq-member-kicker">Selected Tenvo member</span><h3>{selectedMember.name}</h3></div>
            {selectedMember.membership && <span className="sq-membership-tier">{selectedMember.membership.tier}</span>}
          </div>
          <div className="sq-member-facts">
            <div><span>Member status</span><strong>{selectedMember.status.replaceAll("_", " ")}</strong></div>
            <div><span>Member since</span><strong>{dateLabel(selectedMember.memberSince)}</strong></div>
            <div><span>Phone on file</span><strong>{selectedMember.phone ?? "Missing phone"}</strong><small>{selectedMember.phone ? selectedMember.phoneVerified ? "Verified phone" : "Phone is not verified" : "Square lookup requires a phone number."}</small></div>
            <div><span>Membership</span><strong>{selectedMember.membership ? selectedMember.membership.status.replaceAll("_", " ") : "No paid membership"}</strong><small>{selectedMember.membership ? `Tier: ${selectedMember.membership.tier}${selectedMember.membership.currentPeriodEnd ? ` · through ${dateLabel(selectedMember.membership.currentPeriodEnd)}` : ""}` : "This member's loyalty profile remains available without a membership."}</small></div>
          </div>
          <div className="sq-selected-member-action">
            <p className={`sq-phone-verification ${selectedMember.phone && !selectedMember.phoneVerified ? "is-caution" : ""}`}>
              {selectedMember.phone
                ? selectedMember.phoneVerified ? "Verified phone will be used for the Square lookup." : "Phone is not verified. Verify the member's phone before looking up Square."
                : "No phone is on file, so a Square lookup cannot be made for this member."}
            </p>
            <button type="button" className="primary" onClick={loadSelectedMember}
              disabled={!selectedMember.phone || !selectedMember.phoneVerified || busy} data-testid="button-square-selected-member-lookup">
              <Search size={15} aria-hidden="true" />{busy ? "Looking up Square…" : "Look up this member in Square"}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="sq-callout sq-bad" role="alert" data-testid="text-square-loyalty-error">
          <span>{error}{snapshot ? ` Showing the last successful Square refresh from ${dateLabel(snapshot.syncedAt)}.` : " The selected Tenvo member and membership remain available above."}</span>
        </div>
      )}

      {busy && !snapshot && <div className="sq-live-skeleton" aria-busy="true" aria-label="Loading Square loyalty data"><i /><i /><i /></div>}

      {snapshot && (
        <>
          <div className="sq-live-sync" data-testid="text-square-loyalty-sync">
            <span><Clock3 size={15} aria-hidden="true" /> Balance confirmed by Square: <strong>{dateLabel(lastSuccessfulRefreshAt ?? snapshot.syncedAt)}</strong>
              {snapshot.freshness === "stale" && (
                <small className="sq-stale-note" data-testid="text-square-loyalty-stale"> · Square is busy; this is the last confirmed balance, not a new read{snapshot.retryAfterSeconds ? `. Retrying is possible in about ${snapshot.retryAfterSeconds}s` : ""}.</small>
              )}
            </span>
            <span>Selected location: <strong>{selectedLocationText || "Not available"}</strong></span>
          </div>
          <div className="sq-live-connection" role="status" data-testid="text-square-loyalty-live-status">
            <div className="sq-live-connection-row">
              <span className="sq-connection-label">Webhook verification</span>
              <strong className={state.webhook.configured && state.webhook.status !== "storage_unavailable" ? "is-ready" : "is-unavailable"}>
                {state.webhook.status === "storage_unavailable" ? "Event storage unavailable"
                  : state.webhook.configured ? "Server verification configured" : "Configuration incomplete"}
              </strong>
              <small>Configuration does not confirm a subscription in Square Developer Console.</small>
            </div>
            <div className="sq-live-connection-row">
              <span className="sq-connection-label">Persisted signed event receipt</span>
              <strong>{dateLabel(state.webhook.lastReceivedAt)}</strong>
              <small>{state.webhook.lastEventType ? `Last recorded event: ${state.webhook.lastEventType}` : "A receipt timestamp alone does not confirm the Developer Console subscription is enabled."}</small>
            </div>
            <div className="sq-live-connection-row">
              <span className="sq-connection-label">Event stream</span>
              <strong>{liveStatus === "connecting" ? "SSE connecting"
                : liveStatus === "connected" ? "SSE connected"
                  : liveStatus === "reconnecting" ? "SSE reconnecting"
                    : "SSE not connected"}</strong>
              <small>{liveAvailable
                ? `Recent signed event received in this session · ${dateLabel(lastSessionEventAt)}`
                : liveStatus === "connected" ? "Stream is open; waiting for a recent signed event to trigger a fresh Square read."
                  : "The event stream is not currently delivering a recent update."}</small>
            </div>
            <div className="sq-live-connection-row">
              <span className="sq-connection-label">Refresh mode</span>
              <strong>{pollingActive ? "Foreground polling fallback active" : "Recent session event active"}</strong>
              <small>{pollingActive ? "Refreshes every two minutes while this page is visible; manual refresh remains available." : "Polling fallback is paused while a recent signed event has been received in this session."}</small>
            </div>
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
              <strong className="sq-metric" data-testid="text-square-loyalty-balance">{snapshot.account.balance.toLocaleString()}</strong>
              {snapshot.account.lifetimePoints !== null && <small>Lifetime earned: {snapshot.account.lifetimePoints.toLocaleString()}</small>}
              {snapshot.account.expiringPointDeadlines.length > 0 && snapshot.account.expiringPointDeadlines[0].points !== null && (
                <small>Next expiry: {snapshot.account.expiringPointDeadlines[0].points} points · {dateLabel(snapshot.account.expiringPointDeadlines[0].expiresAt)}</small>
              )}
            </div>
            <div className="sq-live-stat">
              <span>Program status</span>
              <strong data-testid="text-square-loyalty-program-status">{snapshot.program.status ? snapshot.program.status.replaceAll("_", " ") : "Details temporarily unavailable"}</strong>
              <small>Square program · {snapshot.program.locationIds.length} participating location(s)</small>
            </div>
          </div>

          <div className="sq-reward-progress" data-testid="section-square-next-reward-progress">
            <div className="sq-reward-progress-copy">
              <span className="sq-member-kicker">Next reward</span>
              {rewardProgress !== null && nextReward ? (
                <>
                  <h3>{nextReward.name}</h3>
                  <p><strong className="sq-metric">{snapshot.account.balance.toLocaleString()}</strong> of <strong className="sq-metric">{nextReward.points!.toLocaleString()}</strong> points · {Math.max(0, nextReward.points! - snapshot.account.balance).toLocaleString()} to go</p>
                </>
              ) : snapshot && hasReachableReward ? (
                <>
                  <h3>All reward tiers reached</h3>
                  <p>The current Square balance meets or exceeds every reward tier returned for this program.</p>
                </>
              ) : (
                <>
                  <h3>Progress unavailable</h3>
                  <p>A current Square balance and a higher reward tier are both needed to calculate progress.</p>
                </>
              )}
            </div>
            {rewardProgress !== null && (
              <div className="sq-progress-track" role="progressbar" aria-label={`Progress to ${nextReward?.name ?? "next reward"}`}
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(rewardProgress)}>
                <span style={{ transform: `scaleX(${rewardProgress / 100})` }} />
              </div>
            )}
            {rewardProgress !== null && nextReward && <small className="sq-progress-foot">{Math.round(rewardProgress)}% of next tier · Square balance only</small>}
          </div>

          <div className="sq-live-grid">
            <div className="sq-live-section" data-testid="section-square-earning-rules">
              <h3>Square earning rules</h3>
              {programDetailsMissing ? (
                <p className="muted" data-testid="text-square-program-details-unavailable">Square program details are temporarily unavailable. The balance above is confirmed.</p>
              ) : snapshot.program.accrualRules.length ? (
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
              {programDetailsMissing ? (
                <p className="muted">Square reward choices are temporarily unavailable.</p>
              ) : snapshot.program.rewardTiers.length ? (
                <ul className="sq-live-list">{snapshot.program.rewardTiers.map((tier) => (
                  <li key={tier.id} data-testid={`row-square-reward-tier-${tier.id}`}>
                    <span><strong>{tier.name}</strong><small>{rewardLabel(tier)}</small></span>
                    <b>{tier.points ?? "—"} pts</b>
                  </li>
                ))}</ul>
              ) : <p className="muted">No Square reward tiers were returned for this program.</p>}
              <h4>Ready to redeem in Square</h4>
              {snapshot.rewardsStatus === "temporarily_unavailable" ? (
                <p className="muted" data-testid="text-square-rewards-unavailable">Square issued rewards could not be loaded right now{snapshot.retryAfterSeconds ? ` (try again in about ${snapshot.retryAfterSeconds}s)` : ""}. The balance above is confirmed.</p>
              ) : snapshot.availableRewards.length ? (
                <ul className="sq-live-list">{snapshot.availableRewards.map((reward) => (
                  <li key={reward.id}><span><strong>{issuedTierName(reward.tierId)}</strong><small>Square status: {reward.status}</small></span><b>{reward.points ?? "—"} pts</b></li>
                ))}</ul>
              ) : <p className="muted">Square reports no issued rewards ready to redeem.</p>}
              {snapshot.rewardsStatus !== "temporarily_unavailable" && snapshot.rewardHistory.length > 0 && (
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
            {snapshot.activityStatus === "temporarily_unavailable" ? (
              <p className="muted" data-testid="text-square-activity-unavailable">Square history is temporarily unavailable{snapshot.retryAfterSeconds ? ` (try again in about ${snapshot.retryAfterSeconds}s)` : ""}. No activity is shown rather than guessing; the balance above is confirmed.</p>
            ) : snapshot.activity.length ? (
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
            {snapshot.purchases.status !== "available" && (
              <p className="sq-callout sq-warn">{snapshot.purchases.status === "permission_missing"
                ? "Square order read permission is missing. Loyalty activity remains available."
                : snapshot.purchases.status === "partial"
                  ? "Linked purchase data is partial. Some orders may be missing."
                  : `Linked purchase data is unavailable (${snapshot.purchases.status.replaceAll("_", " ")}).`}</p>
            )}
            {snapshot.purchases.orders.length ? (
              <ul className="sq-live-purchases">{snapshot.purchases.orders.map((order) => (
                <li key={order.id} data-testid={`row-square-purchase-${order.id}`}>
                  <div><strong>{moneyLabel(order.totalMoney)} · {order.state.toLowerCase()}</strong><small>{dateLabel(order.createdAt)} · {order.locationName ?? "Selected Square location"}</small>
                    {order.items.length > 0 && <small>{order.items.map((item) => `${item.quantity ? `${item.quantity} × ` : ""}${item.name}`).join(", ")}</small>}
                  </div>
                  <span>Square order</span>
                </li>
              ))}</ul>
            ) : snapshot.purchases.status === "available"
              ? <p className="muted">No linked orders were returned in the recent loyalty activity.</p>
              : <p className="muted">No purchase records can be shown while this data source is unavailable.</p>}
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
