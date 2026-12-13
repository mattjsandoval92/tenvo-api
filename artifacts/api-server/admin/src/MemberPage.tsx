/* Member web page on Service UI v2. The business comes from the link (?member=1&tenant=<slug>), so
   members never type it. New members join with name, email and mobile, then a texted code, the same
   as the app. Members who signed up by email can still sign in by email. */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { MemberClubCard } from "./MemberClubCard";
import { subscriptionDisplay, type MemberSubscription } from "./member-subscription";
import { TvRoot, Button, Card, Field, Money, EmptyState } from "./ui2";
import { brandStyle, useBusinessBrand } from "./business-brand";
import "./member-page.css";

type SignIn = "join" | "phone" | "email";
const CONSENT_VERSION = "signup-2026-10-06-v1";
// Businesses with their own privacy policy. Others show none rather than another business's.
const PRIVACY: Record<string, string> = { "hammer-burger": "/privacy-policy", "cold-beer": "/cold-beer/privacy" };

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
  const [slug] = useState(new URLSearchParams(window.location.search).get("tenant") ?? "");
  const brand = useBusinessBrand(slug);
  useEffect(() => { document.title = brand?.name ? `${brand.name} · Member card` : "Member card"; }, [brand?.name]);
  const [how, setHow] = useState<SignIn>("join");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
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

  const phoneDigits = phone.replace(/\D/g, "");
  const phoneValid = phoneDigits.length === 10 || (phoneDigits.length === 11 && phoneDigits.startsWith("1"));
  const canSend = how === "email" ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    : phoneValid && (how === "phone" || (name.trim().length >= 2 && (!email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))));

  function switchTo(next: SignIn) {
    setHow(next); setSent(false); setCode(""); setError(""); setNote("");
  }

  async function requestCode(event?: FormEvent) {
    event?.preventDefault();
    if (!canSend) return;
    setError("");
    setNote("");
    setCode("");
    try {
      const result = how === "email"
        ? await call("/auth/request-code", { method: "POST", body: JSON.stringify({ email: email.trim() }) })
        : await call("/auth/phone/request-code", { method: "POST", body: JSON.stringify({ phone }) });
      setSent(true);
      if (typeof result.code === "string" && /^\d{6}$/.test(result.code)) {
        setCode(result.code);
        setNote(`Development sign-in code: ${result.code}`);
      } else {
        setNote(how === "email" ? "If that email belongs to a member, a code is on its way." : "We texted you a 6-digit code.");
      }
    } catch (cause) {
      const message = (cause as Error).message;
      setError(/SMS sign-in is not available|Unable to send/i.test(message)
        ? "Texting codes isn't working right now. Sign in with email instead, or try again later."
        : message);
    }
  }

  async function verify(event?: FormEvent) {
    event?.preventDefault();
    if (code.length !== 6) return;
    setError("");
    try {
      if (how === "email") {
        await call("/auth/verify-code", { method: "POST", body: JSON.stringify({ email: email.trim(), code }) });
      } else {
        await call("/auth/phone/verify-code", { method: "POST", body: JSON.stringify({ phone, code }) });
        // A new member's details are saved once; an existing member's are left as they are.
        if (how === "join") {
          await call("/me/signup", {
            method: "POST",
            body: JSON.stringify({ name: name.trim(), email: email.trim(), marketingSms: false, marketingEmail: false, birthdayBurger: false, consentVersion: CONSENT_VERSION }),
          }).catch(() => undefined);
        }
      }
      setCode("");
      setNote("");
      setConnected(true);
    } catch (cause) {
      const message = (cause as Error).message;
      if (/verify this phone from your account/i.test(message)) {
        switchTo("email");
        setError("This number is on an account that signs in by email. Sign in with your email below.");
      } else setError(message);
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

  const businessName = brand?.name ?? "";
  const pass = brand?.pass ?? "member card";
  const shell = (body: ReactNode, title: string) => <TvRoot dark={false} className="mp">
    <div className="mp-app" style={brandStyle(brand ?? undefined)}>
      <header className="mp-band">{businessName && <p className="mp-eyebrow">{businessName}</p>}<h1>{title}</h1></header>
      <main className="mp-main">{body}</main>
      <footer className="mp-foot">{PRIVACY[slug] && <a href={PRIVACY[slug]}>Privacy policy</a>}<a href={`/delete-account/${encodeURIComponent(slug)}`}>Delete my account</a></footer>
    </div>
  </TvRoot>;

  if (!slug || brand === null) {
    return shell(<EmptyState title="Open your business's link" body="This page works from the link your business shares, such as on its website or a receipt. Ask them for it, then open it here." />, "Your member card");
  }
  if (checkingSession || brand === undefined) {
    return shell(<p className="mp-muted" role="status">Loading…</p>, "Your member card");
  }

  if (!connected) {
    const title = sent ? "Enter your code" : how === "join" ? (brand.operatingMode === "club" ? `Join the club. Your ${pass} lives here.` : `Join ${businessName}. Your ${pass} lives here.`) : "Welcome back.";
    return shell(<>
      {!sent ? <form className="mp-form" onSubmit={requestCode} noValidate>
        {how === "join" && <Field label="Name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />}
        {how !== "phone" && <Field label="Email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} help={how === "join" ? "Optional. For receipts only." : undefined} />}
        {how !== "email" && <Field label="Mobile number" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(555) 555-0123" help="We text a 6-digit code. No password." />}
        {error && <p className="mp-error" role="alert">{error}</p>}
        <Button type="submit" variant="primary" className="tv-btn--business" size="lg" block disabled={!canSend}>{how === "email" ? "Email me a code" : "Text me a code"}</Button>
        {how === "join" && <p className="mp-fine">By joining you agree to {businessName}'s terms. Message and data rates may apply.</p>}
      </form> : <form className="mp-form" onSubmit={verify}>
        <p className="mp-muted">{how === "email" ? `We sent a code to ${email.trim()}.` : `We texted a code to ${phone}.`}</p>
        <Field label="6-digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} autoFocus />
        {error && <p className="mp-error" role="alert">{error}</p>}
        {note && <p className="mp-muted" role="status" aria-live="polite">{note}</p>}
        <Button type="submit" variant="primary" className="tv-btn--business" size="lg" block disabled={code.length !== 6}>{how === "join" ? "Join" : "Sign in"}</Button>
        <Button size="lg" block onClick={() => requestCode()}>Send a new code</Button>
        <button type="button" className="mp-link" onClick={() => switchTo(how)}>Change {how === "email" ? "email" : "number"}</button>
      </form>}
      {!sent && <div className="mp-switch">
        {how === "join" ? <button type="button" className="mp-link" onClick={() => switchTo("phone")}>Already a member? Sign in with your number</button>
          : <button type="button" className="mp-link" onClick={() => switchTo("join")}>New here? Join {businessName}</button>}
        {how !== "email" ? <button type="button" className="mp-link" onClick={() => switchTo("email")}>Signed up with email? Sign in with email</button>
          : <button type="button" className="mp-link" onClick={() => switchTo("phone")}>Sign in with your number instead</button>}
      </div>}
      <p className="mp-fine">You stay signed in on this browser for up to 8 hours.</p>
    </>, title);
  }

  const status = subscriptionDisplay(membership);
  return shell(<>
    <MemberClubCard apiBase="" tenantSlug={slug} getToken={getToken} expanded={expanded} onExpandedChange={setExpanded} refreshKey={cardRefresh} onMembershipChange={setMembership} />
    {note && <p className="mp-muted" role="status">{note}</p>}
    {error && <p className="mp-error" role="alert">{error}</p>}
    {plans.length > 0 && <Card title="Memberships">
      <ul className="mp-plans">{plans.map((p) => <li key={p.id}>
        <div><strong>{p.name}</strong><span><Money cents={p.priceCents} /> {p.billingCadence === "annual" ? "a year" : "a month"}</span>{p.description && <small>{p.description}</small>}</div>
        <Button variant="primary" className="tv-btn--business" disabled={!p.stripeConfigured} onClick={() => subscribe(p.id)}>{p.stripeConfigured ? "Join" : "Not available yet"}</Button>
      </li>)}</ul>
      <p className="mp-fine mp-plans__note">Your membership starts once payment goes through. You can cancel any time; it ends when your paid period does.</p>
    </Card>}
    <div className="mp-actions">
      {status.canCancel || status.scheduled ? <Button disabled={canceling || !status.canCancel} onClick={cancel}>{canceling ? "Cancelling…" : status.scheduled ? "Cancellation scheduled" : "Cancel at period end"}</Button> : null}
      <Button variant="ghost" onClick={signOut}>Sign out</Button>
    </div>
  </>, `Your ${pass}`);
}
