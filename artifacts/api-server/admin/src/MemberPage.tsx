import { useCallback, useEffect, useState } from "react";
import { MemberClubCard } from "./MemberClubCard";
import { subscriptionDisplay, type MemberSubscription } from "./member-subscription";

type MemberPlan = {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  billingCadence: "monthly" | "annual";
  stripeConfigured: boolean;
};

export function MemberPage() {
  // Preserve the intent across React StrictMode's effect cleanup/replay. URL
  // cleanup must never turn a failed checkout return into ordinary restoration.
  const [checkoutIntent] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return {
      returned: params.get("checkout") === "return",
      cancelled: params.get("checkout") === "cancelled",
      returnState: params.get("return_state") ?? undefined,
    };
  });
  const [slug, setSlug] = useState(new URLSearchParams(window.location.search).get("tenant") ?? "");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [note, setNote] = useState("");
  const [connected, setConnected] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [plans, setPlans] = useState<MemberPlan[]>([]);
  const [error, setError] = useState("");
  const [membership, setMembership] = useState<MemberSubscription | null>();
  const [cardRefresh, setCardRefresh] = useState(0);
  const [canceling, setCanceling] = useState(false);
  const getToken = useCallback(() => undefined, []);

  async function call(path: string, init: RequestInit = {}) {
    const r = await fetch(`/api${path}`, {
      ...init,
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Tenvo-Member-Browser": "true",
        ...(!connected && slug ? { "X-Tenant-Id": slug } : {}),
        ...init.headers,
      },
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      throw new Error(r.status === 429 ? "Too many attempts. Try again later." : j.message ?? "Request failed.");
    }
    return j;
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const checkoutReturn = checkoutIntent.returned;
    const checkoutCancelled = checkoutIntent.cancelled;
    const returnState = checkoutIntent.returnState;
    if (checkoutReturn || checkoutCancelled) {
      setNote(checkoutReturn
        ? "You’re back from checkout. Membership access changes only after Stripe confirms payment."
        : "You left checkout. This return does not activate or change your membership.");
      params.delete("checkout");
      params.delete("return_state");
      const query = params.toString();
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
      );
    }

    let active = true;
    call(
      checkoutReturn || checkoutCancelled ? "/me/checkout-return" : "/me",
      checkoutReturn || checkoutCancelled
        ? { method: "POST", body: JSON.stringify({ returnState }) }
        : undefined,
    )
      .then((j) => {
        if (active) {
          if ((checkoutReturn || checkoutCancelled) && j.status !== "payment_pending") {
            setError("Checkout status could not be confirmed. Your membership has not been changed.");
            return;
          }
          setConnected(true);
        }
      })
      .catch((cause) => {
        if (active && (checkoutReturn || checkoutCancelled ||
            !/sign in|authentication/i.test((cause as Error).message))) {
          if (checkoutReturn || checkoutCancelled) setNote("");
          setError((cause as Error).message);
        }
      })
      .finally(() => {
        if (active) setCheckingSession(false);
      });
    return () => {
      active = false;
    };
    // Session restoration runs once; tenant selection is only used by sign-in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!connected) return;
    call("/club/plans")
      .then((j) => setPlans(j.plans ?? []))
      .catch((cause) => setError((cause as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  async function subscribe(planId: string) {
    setError("");
    try {
      const j = await call("/memberships/subscribe", {
        method: "POST",
        body: JSON.stringify({ planId }),
      });
      if (!j.checkoutUrl) throw new Error("Checkout is unavailable.");
      window.location.assign(j.checkoutUrl);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function requestCode() {
    setError("");
    setNote("");
    setCode("");
    try {
      const result = await call("/auth/request-code", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      setSent(true);
      if (typeof result.code === "string" && /^\d{6}$/.test(result.code)) {
        setCode(result.code);
        setNote(`Development sign-in code: ${result.code}`);
      } else {
        setNote("If that email belongs to a member, a code is on its way.");
      }
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function verify() {
    setError("");
    try {
      await call("/auth/verify-code", {
        method: "POST",
        body: JSON.stringify({ email, code }),
      });
      setCode("");
      setNote("");
      setConnected(true);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function cancel() {
    if (canceling || !subscriptionDisplay(membership).canCancel) return;
    if (!window.confirm("Cancel at the end of the current billing period?")) return;
    setError("");
    setCanceling(true);
    try {
      await call("/memberships/cancel", { method: "POST" });
      // Rehydrate authoritative state instead of retaining a transient notice
      // or treating the cancellation response as an activation response.
      setMembership(undefined);
      setNote("");
      setCardRefresh((value) => value + 1);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setCanceling(false);
    }
  }

  async function signOut() {
    setError("");
    try {
      await call("/auth/logout", { method: "POST" });
      setConnected(false);
      setPlans([]);
      setExpanded(false);
      setSent(false);
      setMembership(undefined);
      setNote("");
    } catch (cause) {
      setError(`Sign-out could not be confirmed. ${(cause as Error).message}`);
    }
  }

  if (checkingSession) {
    return <div className="member-page"><p className="muted">Restoring your secure member session…</p></div>;
  }

  return <div className="member-page">
    <p className="eyebrow">MEMBER SELF-SERVICE</p><h1>Your club card.</h1>
    {!connected ? <section className="card form-grid">
      <label>Club (tenant slug)<input value={slug} onChange={(e) => setSlug(e.target.value)} /></label>
      <label>Email<input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      {sent && <label>Six-digit code<input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} /></label>}
      {error && <p className="error" role="alert">{error}</p>}{note && <p className="muted" role="status" aria-live="polite">{note}</p>}
      <p className="muted">You stay signed in on this browser for up to 8 hours. The session is held in a protected cookie, never a URL or browser storage.</p>
      {sent ? <button className="primary" disabled={code.length !== 6} onClick={verify}>Verify and sign in</button> : null}
      <button className={sent ? "" : "primary"} disabled={!email || !slug} onClick={requestCode}>{sent ? "Send a new code" : "Email me a code"}</button>
    </section> : <>
      <MemberClubCard apiBase="" tenantSlug={slug} getToken={getToken} expanded={expanded} onExpandedChange={setExpanded} refreshKey={cardRefresh} onMembershipChange={setMembership} />
      <section className="card"><h2>Choose a tier</h2>{error && <p className="error" role="alert">{error}</p>}
        <div className="record-list">{plans.map((p) => <div className="staff-row" key={p.id}><div><strong>{p.name}</strong><span>${(p.priceCents / 100).toFixed(2)} · {p.billingCadence}</span><small>{p.description}</small></div><button className="primary" disabled={!p.stripeConfigured} onClick={() => subscribe(p.id)}>Subscribe</button></div>)}</div>
        <p className="muted">Membership activates only after billing confirms payment. You can schedule cancellation at the end of your paid period; staff cannot enroll members here.</p></section>
      {error && <p className="error" role="alert">{error}</p>}{note && <p className="muted">{note}</p>}
      <div className="inline-form"><button disabled={canceling || !subscriptionDisplay(membership).canCancel} onClick={cancel}>{canceling ? "Scheduling cancellation…" : subscriptionDisplay(membership).scheduled ? "Cancellation scheduled" : "Cancel at period end"}</button><button onClick={signOut}>Sign out</button></div>
    </>}
    <p className="muted"><a href="/tenvo-dashboard/integration/tenvo-web-expo-integration.html" download>Download web / Expo integration guide</a></p>
  </div>;
}