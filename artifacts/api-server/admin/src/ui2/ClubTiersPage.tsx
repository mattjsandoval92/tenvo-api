/* v2 Club tiers: the business's paid tiers, its template pack (only when it has one), and for owners and
   Tenvo the Stripe connection and live-billing readiness. Every billing call, guard and test ID is the
   same as the old ClubTiersPanel; the screen moves to v2 and the copy says what each state means. */
import { useEffect, useState } from "react";
import { CreditCard, RefreshCw } from "lucide-react";
import { api } from "../api";
import { Badge, Button, Card, EmptyState, LoadingRows, Message, Money, Select } from "./index";
import "./pages.css";

const msg = (e: unknown) => { const m = (e as Error).message; return /429|rate|too many/i.test(m) ? "Too many attempts. Wait a moment and try again." : m; };
type StripeStatus = {
  mode: "live" | "sandbox";
  credentialConfigured: boolean; webhookConfigured: boolean; expectedPlatformAccountId: string;
  expectedConnectedAccountId: string; platformAccountVerified: boolean; connectedAccountVerified: boolean;
  onboardingComplete: boolean; chargesEnabled: boolean; payoutsEnabled: boolean; linkedToTenant: boolean;
};
type VerifiedPlan = {
  name: string; planId: string | null; productId: string; amountCents: number;
  billingCadence: "monthly" | "annual"; prices: Array<{ id: string; nickname: string | null }>; mappedPriceId: string | null;
};
type PlansResponse = { plans: any[]; checkoutReady: boolean; templatePack?: string | null };
const cadence = (c: string) => (c === "annual" ? "a year" : "a month");
const HAMMER_TEMPLATES: Array<[string, number, string, string]> = [
  ["Mug Club (Paid)", 1500, "monthly", "Mug stays at HB. Extra 4oz at the same price. 10% off everything else. Excludes other discounts, happy hour, merch and events (TBD)."],
  ["Burger Club (Paid)", 1500, "monthly", "One free special monthly. Same 10% off. Excludes other discounts, happy hour, merch and events (TBD)."],
  ["Hammer Head VIP (Paid)", 30000, "annual", "Both clubs. 15% instead of 10%. Same exclusions (TBD)."],
];

export function ClubTiersPage({ role }: { role: string }) {
  const [data, setData] = useState<PlansResponse>();
  const [error, setError] = useState(""), [ok, setOk] = useState("");
  const [stripeStatus, setStripeStatus] = useState<StripeStatus>();
  const [verifiedPrices, setVerifiedPrices] = useState<VerifiedPlan[]>([]);
  const [selectedPrices, setSelectedPrices] = useState<Record<string, string>>({});
  const [billingError, setBillingError] = useState("");
  const [billingBusy, setBillingBusy] = useState(false);
  const isOwner = role === "owner";
  const canManageBilling = isOwner || role === "platform_admin";
  const load = () => api<PlansResponse>("/api/admin/club/plans").then(setData).catch((c) => setError(msg(c)));
  async function loadStripeStatus() {
    try { const status = await api<StripeStatus>("/api/admin/stripe/billing/status"); if (status) setStripeStatus(status); }
    catch (cause) { setBillingError(msg(cause)); }
  }
  async function loadVerifiedPrices() {
    setBillingBusy(true); setBillingError("");
    try {
      const result = await api<{ plans: VerifiedPlan[] }>("/api/admin/stripe/club-prices");
      setVerifiedPrices(result.plans);
      setSelectedPrices((current) => Object.fromEntries(result.plans
        .filter((plan) => plan.planId && plan.prices.length)
        .map((plan) => {
          const selected = current[plan.planId!];
          return [plan.planId!, plan.prices.some((price) => price.id === selected) ? selected : plan.prices[0]!.id];
        })));
    } catch (cause) { setBillingError(msg(cause)); } finally { setBillingBusy(false); }
  }
  useEffect(() => { load(); if (canManageBilling) loadStripeStatus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function install() {
    if (!window.confirm("Add the three paid Hammer Burger tiers? Existing plans and memberships stay as they are.")) return;
    try { await api("/api/admin/club/hammer-tiers", { method: "POST" }); setOk("Paid tiers added. Existing plans and memberships weren't changed."); await load(); } catch (c) { setError(msg(c)); }
  }
  async function connectTapPass() {
    setBillingBusy(true); setBillingError("");
    try {
      const result = await api<{ url: string | null; onboardingComplete: boolean }>("/api/admin/stripe/connect", { method: "POST", body: JSON.stringify({}) });
      if (result.url) { window.location.assign(result.url); return; }
      await loadStripeStatus();
      setOk("Stripe merchant verified and connected.");
    } catch (cause) { setBillingError(msg(cause)); } finally { setBillingBusy(false); }
  }
  async function mapPrice(planId: string) {
    if (!data) { setBillingError("Wait for the current price links to load before linking a price."); return; }
    const alreadyMapped = verifiedPrices.some((plan) => plan.planId === planId && !!plan.mappedPriceId) || !!data.plans.some((plan) => plan.id === planId && plan.stripeConfigured);
    if (alreadyMapped) { setBillingError("This tier already has a Stripe price linked. Existing links can't be replaced."); return; }
    const priceId = selectedPrices[planId];
    if (!priceId) return;
    setBillingBusy(true); setBillingError(""); setOk("");
    try {
      await api("/api/admin/stripe/club-prices/map", { method: "POST", body: JSON.stringify({ planId, priceId }) });
      setOk("Stripe price linked to the tier.");
      await Promise.all([load(), loadVerifiedPrices()]);
    } catch (cause) { setBillingError(msg(cause)); } finally { setBillingBusy(false); }
  }
  const isPlanMapped = (plan: VerifiedPlan) => !!plan.mappedPriceId || !!data?.plans.some((item) => item.id === plan.planId && item.stripeConfigured);
  const activePaidPlans = data?.plans.filter((plan) => plan.active && plan.priceCents > 0) ?? [];
  const allActivePaidPlansMapped = activePaidPlans.length > 0 && activePaidPlans.every((plan) => plan.stripeConfigured);
  const s = stripeStatus;
  const merchantReady = !!s && s.onboardingComplete && s.chargesEnabled && s.payoutsEnabled;
  const liveBillingReady = Boolean(s?.mode === "live" && s.credentialConfigured && s.platformAccountVerified && s.connectedAccountVerified && s.linkedToTenant && merchantReady && s.webhookConfigured && allActivePaidPlansMapped);
  const steps: string[] = [];
  if (!s) steps.push("Load the current Stripe billing status.");
  else {
    if (s.mode !== "live") steps.push("Live billing runs only in production.");
    if (!s.credentialConfigured) steps.push("Add the live Stripe API key.");
    if (!s.platformAccountVerified) steps.push("Verify the TapPass platform account.");
    if (!s.connectedAccountVerified || !s.linkedToTenant) steps.push("Verify and link this business's Stripe merchant.");
    if (!merchantReady) steps.push("Make sure the merchant can take charges and receive payouts.");
    if (!s.webhookConfigured) steps.push("Add the live webhook signing secret.");
  }
  if (!data) steps.push("Load this business's tiers and price links.");
  else if (activePaidPlans.length === 0) steps.push("Turn on at least one paid tier.");
  else if (!allActivePaidPlansMapped) steps.push("Link a Stripe price to every active paid tier.");

  if (!data && !error) return <LoadingRows label="Loading tiers" />;
  const okBadge = (good: boolean, yes: string, no: string, testid?: string) => <Badge tone={good ? "success" : "danger"}><span data-testid={testid}>{good ? yes : no}</span></Badge>;

  return <div className="tv-pg">
    {error && <Message>{error}</Message>}
    {ok && <Message tone="ok"><span data-testid="status-billing-success">{ok}</span></Message>}

    <Card title="Tiers" action={data && (data.checkoutReady ? <Badge tone="success">Members can join</Badge> : <Badge tone="warning">Checkout not ready</Badge>)}>
      {data && data.plans.length === 0 ? <EmptyState icon={<CreditCard size={28} aria-hidden />} title="No tiers yet" body={data.templatePack === "hammer" ? "Add the Hammer Burger tiers below, or ask Tenvo to set up your tiers." : "Ask Tenvo to set up your club tiers."} />
        : <ul className="tv-pg-list">{(data?.plans ?? []).map((p) => <li key={p.id}><div className="tv-pg-item tv-pg-item--static tv-pg-item--top">
          <span className="tv-pg-item__main"><strong>{p.name}</strong>{p.description && <span className="tv-pg-wrap">{p.description}</span>}{p.benefits?.length > 0 && <span className="tv-pg-wrap">Includes: {p.benefits.map((b: any) => b.label).join(", ")}</span>}</span>
          <span className="tv-pg-item__meta"><Money cents={p.priceCents} /> {cadence(p.billingCadence)}</span>
          <span className="tv-pg-item__end tv-pg-actions">{p.active === false && <Badge>Off</Badge>}{p.stripeConfigured ? <Badge tone="success">Price linked</Badge> : <Badge tone="warning">No Stripe price</Badge>}</span>
        </div></li>)}</ul>}
      {data && !data.checkoutReady && data.plans.length > 0 && <p className="tv-pg-note tv-pg-pad">Members can't join until a tier has a Stripe price linked{canManageBilling ? ". Set that up under Stripe below." : ". Ask the owner or Tenvo."}</p>}
    </Card>

    {data?.templatePack === "hammer" && !HAMMER_TEMPLATES.every(([n]) => data.plans.some((p) => p.name === n)) && <Card title="Hammer Burger tier templates">
      <ul className="tv-pg-list">{HAMMER_TEMPLATES.map(([n, cents, c, d]) => <li key={n}><div className="tv-pg-item tv-pg-item--static tv-pg-item--top"><span className="tv-pg-item__main"><strong>{n}</strong><span className="tv-pg-wrap">{d}</span></span><span className="tv-pg-item__meta"><Money cents={cents} /> {cadence(c)}</span><span /></div></li>)}</ul>
      <div className="tv-pg-actions tv-pg-pad"><Button variant="primary" disabled={!isOwner} onClick={install} data-testid="button-install-paid-club-tiers">Add these tiers</Button>{!isOwner && <span className="tv-pg-note">Only the owner can add tiers.</span>}</div>
    </Card>}

    {canManageBilling && <Card title={`Stripe${s ? (s.mode === "live" ? "" : " (sandbox)") : ""}`} action={<Button size="sm" icon={<RefreshCw size={14} aria-hidden />} onClick={loadStripeStatus} disabled={billingBusy} data-testid="button-refresh-stripe-status">Refresh</Button>}>
      <div className="tv-pg-form">
        <p className="tv-pg-note">Tenvo checks the TapPass platform account and this business's existing Stripe merchant before linking them. It never creates Stripe accounts, products or prices.</p>
        {billingError && <Message><span data-testid="status-stripe-billing-error">{billingError}</span></Message>}
        <dl className="tv-pg-rows tv-pg-rows--boxed">
          <div><dt>TapPass platform</dt><dd><span className="tv-pg-id" data-testid="text-platform-test-account-id">{s?.expectedPlatformAccountId ?? "Loading…"}</span> <span data-testid="status-platform-test-account" className="tv-pg-note">{s?.platformAccountVerified ? "Verified" : s?.credentialConfigured ? "Not verified" : "Stripe key not added"}</span></dd></div>
          <div><dt>Business merchant</dt><dd><span className="tv-pg-id" data-testid="text-connected-test-account-id">{s?.expectedConnectedAccountId ?? "Loading…"}</span> <span data-testid="status-connected-test-account" className="tv-pg-note">{s?.connectedAccountVerified ? "Verified" : s?.credentialConfigured ? "Not verified" : "Available once the Stripe key is added"}</span></dd></div>
        </dl>
        {s && !s.credentialConfigured && <div className="tv-pg-callout">Add the {s.mode} Stripe key before verifying the merchant. No other Stripe account is used in its place.</div>}
        {s?.credentialConfigured && s.platformAccountVerified && s.connectedAccountVerified && <div className={`tv-pg-callout ${merchantReady ? "tv-pg-callout--ok" : ""}`} role="status">
          {s.linkedToTenant ? `Linked to this business · ${s.onboardingComplete ? "onboarding done" : "onboarding not finished"} · ${s.chargesEnabled ? "can take charges" : "can't take charges"} · ${s.payoutsEnabled ? "payouts on" : "payouts off"}` : "Both accounts are verified. Link the merchant to this business to continue."}
        </div>}
        <div className="tv-pg-actions">
          <Button variant="primary" onClick={connectTapPass} disabled={billingBusy || !s?.credentialConfigured} data-testid="button-connect-tappass-test">
            {billingBusy ? "Checking…" : s?.linkedToTenant ? (s.onboardingComplete ? "Check connection again" : s.mode === "live" ? "Check the live merchant" : "Continue Stripe onboarding") : `Verify and link the ${s?.mode ?? "sandbox"} merchant`}
          </Button>
        </div>
        {s?.linkedToTenant && s.connectedAccountVerified && <div className="tv-pg-sub-section">
          <div className="tv-pg-head"><div><h3 className="tv-pg-h3">Link Stripe prices to tiers</h3><p className="tv-pg-sub">Only active monthly or yearly USD prices on the expected product, at the tier's amount, can be linked. A link can't be replaced once saved.</p></div>
            <Button size="sm" onClick={loadVerifiedPrices} disabled={billingBusy} data-testid="button-load-verified-prices">{billingBusy ? "Checking…" : "Find prices"}</Button></div>
          {verifiedPrices.map((plan) => <div className="tv-pg-price-row" key={plan.productId} data-testid={`row-verified-product-${plan.productId}`}>
            <div className="tv-pg-item__main"><strong>{plan.name}</strong><span><Money cents={plan.amountCents} /> {cadence(plan.billingCadence)} · <span className="tv-pg-id">{plan.productId}</span></span></div>
            {isPlanMapped(plan) ? <div data-testid={`status-price-mapped-${plan.planId ?? plan.productId}`} className="tv-pg-actions"><Badge tone="success">Linked</Badge>{plan.mappedPriceId && <span className="tv-pg-id">{plan.mappedPriceId}</span>}</div>
              : !plan.planId ? <span className="tv-pg-note">Add the tier first, then link its price.</span>
              : plan.prices.length === 0 ? <span className="tv-pg-note">No matching active price found. Nothing was changed.</span>
              : <div className="tv-pg-inline">
                <Select label="Stripe price" value={selectedPrices[plan.planId] ?? ""} onChange={(e) => setSelectedPrices({ ...selectedPrices, [plan.planId!]: e.target.value })} data-testid={`select-price-${plan.planId}`}>
                  {plan.prices.map((price) => <option key={price.id} value={price.id}>{price.nickname ? `${price.nickname} · ` : ""}{price.id}</option>)}
                </Select>
                <Button variant="primary" onClick={() => mapPrice(plan.planId!)} disabled={billingBusy || !data || !selectedPrices[plan.planId] || isPlanMapped(plan)} data-testid={`button-map-price-${plan.planId}`}>Link price</Button>
              </div>}
          </div>)}
        </div>}
        {s && !s.webhookConfigured && <p className="tv-pg-note">Stripe webhooks aren't set up. Coming back from checkout never turns on a paid membership by itself.</p>}
      </div>
    </Card>}

    {canManageBilling && <Card title={<span id="stripe-readiness-title">Live billing {liveBillingReady ? <Badge tone="success">Ready</Badge> : <Badge tone="warning">Not ready</Badge>}</span>} action={<Button size="sm" onClick={() => { loadStripeStatus(); load(); }} disabled={billingBusy} data-testid="button-refresh-stripe-readiness">Check again</Button>}>
      <div className="tv-pg-form" aria-labelledby="stripe-readiness-title">
        <p className="tv-pg-note" data-testid="status-live-billing-readiness">{liveBillingReady
          ? "The live Stripe account, this business's merchant, the webhook secret and every active paid tier are verified. Members pay the business directly, with no TapPass fee."
          : "Live billing needs a verified Stripe account, this business's merchant linked and able to take payments, the webhook secret, and a price on every active paid tier. Returning from checkout never turns on a membership by itself."}</p>
        {!s ? <div data-testid="loading-stripe-readiness"><LoadingRows label="Loading readiness" rows={2} /></div> : <>
          <dl className="tv-pg-rows tv-pg-rows--boxed">
            <div><dt>TapPass platform</dt><dd>{okBadge(s.platformAccountVerified, "Verified", "Not verified", "status-platform-approval")}</dd></div>
            <div><dt>Business merchant</dt><dd>{okBadge(s.linkedToTenant && s.connectedAccountVerified, "Verified and linked", "Not linked")} <span className="tv-pg-note">{s.chargesEnabled ? "Takes charges" : "Can't take charges"} · {s.payoutsEnabled ? "payouts on" : "payouts off"}</span></dd></div>
            <div><dt>Mode</dt><dd data-testid="text-stripe-integration-mode">{s.mode === "live" ? "Live" : "Sandbox"}</dd></div>
            <div><dt>Webhook secret</dt><dd>{okBadge(s.webhookConfigured, "Added", "Not added", "status-test-stripe-configuration")}</dd></div>
            {(data?.plans ?? []).map((plan) => <div key={plan.id} data-testid={`row-readiness-plan-${plan.id}`}><dt>{plan.name}</dt><dd>{plan.active ? "On" : "Off"} · <Money cents={plan.priceCents} /> {cadence(plan.billingCadence)} <Badge tone={plan.stripeConfigured ? "success" : "danger"}><span data-testid={`status-readiness-mapping-${plan.id}`}>{plan.stripeConfigured ? "Price linked" : "No price"}</span></Badge></dd></div>)}
          </dl>
          {steps.length > 0 && <div className="tv-pg-callout tv-pg-callout--info"><strong>Still to do</strong><ul>{steps.map((step, i) => <li key={`${i}-${step}`} data-testid={`text-readiness-step-${i}`}>{step}</li>)}</ul></div>}
          <p className="tv-pg-note">Webhook address: https://tenvo.app/api/webhooks/stripe (invoice.paid, invoice.payment_failed, customer.subscription.updated, customer.subscription.deleted). It's confirmed working once a signed live event arrives.</p>
        </>}
      </div>
    </Card>}
  </div>;
}
