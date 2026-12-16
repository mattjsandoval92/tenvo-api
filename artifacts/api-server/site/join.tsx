// Public rewards join page: /join/<slug>. A guest scans the table or bar QR, gets a one-time
// code by text (or email when texting is not set up), adds a name, and gets a member card with a
// QR staff can scan. Each business keeps its own sign-in token on the device, so joining two
// businesses on one phone never mixes them up.
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { QRCodeSVG } from "qrcode.react";

type Reward = { id: string; name: string; description: string | null; points: number };
type Program = {
  tenantId: string;
  slug: string;
  name: string;
  brand: { primary: string; onPrimary: string; background: string; surface: string; text: string; mutedText: string; logoUrl: string | null };
  pointsPerDollar: number;
  rewards: Reward[];
  signIn: { sms: boolean; email: boolean };
  wallet?: { apple: boolean; google: boolean };
};
type Card = { name: string; balance: number; qrPayload: string; lookupCode: string; rewards: Reward[] };

const slug = decodeURIComponent(location.pathname.split("/").filter(Boolean)[1] ?? "");
const tokenKey = `tenvo:join:${slug}`;
// Apple devices get the Apple Wallet button; everything else gets Google Wallet.
const appleDevice = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);

async function api<T>(path: string, init: RequestInit & { token?: string; tenantId?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (init.body) headers["Content-Type"] = "application/json";
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.tenantId) headers["X-Tenant-Id"] = init.tenantId;
  const res = await fetch(`/api${path}`, { ...init, headers, credentials: "omit" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.message ?? "Something went wrong. Try again."), { status: res.status, code: body.error });
  return body as T;
}

function applyBrand(brand: Program["brand"]) {
  const root = document.documentElement.style;
  root.setProperty("--brand", brand.primary);
  root.setProperty("--on-brand", brand.onPrimary);
  root.setProperty("--bg", brand.background);
  root.setProperty("--surface", brand.surface);
  root.setProperty("--text", brand.text);
  root.setProperty("--muted", brand.mutedText);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", brand.primary);
}

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });

function Brand({ program }: { program: Program }) {
  return (
    <div className="brand">
      {program.brand.logoUrl
        ? <img src={program.brand.logoUrl} alt={program.name} />
        : <><span className="mark" aria-hidden="true">{program.name.slice(0, 1)}</span><strong>{program.name}</strong></>}
    </div>
  );
}

function RewardList({ rewards, balance }: { rewards: Reward[]; balance?: number }) {
  if (!rewards.length) return <p className="note">Rewards are coming soon.</p>;
  return (
    <ul className="rewards">
      {rewards.map((r) => (
        <li key={r.id} className={balance !== undefined && balance >= r.points ? "ready" : ""}>
          <span>{r.name}{r.description ? <small>{r.description}</small> : null}</span>
          <span className="pts">{fmt(r.points)} pts</span>
        </li>
      ))}
    </ul>
  );
}

function App() {
  const [program, setProgram] = useState<Program | null>(null);
  const [fatal, setFatal] = useState("");
  const [step, setStep] = useState<"start" | "code" | "name" | "card">("start");
  const [method, setMethod] = useState<"sms" | "email">("sms");
  const [contact, setContact] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(tokenKey));
  const [card, setCard] = useState<Card | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [devCode, setDevCode] = useState("");
  const [walletBusy, setWalletBusy] = useState(false);

  useEffect(() => {
    api<Program>(`/loyalty/${encodeURIComponent(slug)}/join`)
      .then((p) => {
        setProgram(p);
        applyBrand(p.brand);
        document.title = `Join ${p.name} Rewards`;
        if (!p.signIn.sms) setMethod("email");
      })
      .catch((e) => setFatal(e.status === 404 || e.status === 400 ? "This rewards program is not open yet." : e.message));
  }, []);

  async function loadCard(t: string, p: Program) {
    const me = await api<{ member: { name: string } }>("/me", { token: t });
    // Email sign-in stores the address as the name until the guest gives one.
    const named = me.member.name?.trim() ?? "";
    if (named.length < 2 || named.includes("@")) { setStep("name"); return; }
    const [id, points, catalog] = await Promise.all([
      api<{ qrPayload: string; lookupCode: string }>("/me/identification", { token: t }),
      api<{ spendableBalance: number }>("/member/points", { token: t }),
      api<{ catalog: Reward[] }>("/member/points/catalog", { token: t }).catch(() => ({ catalog: p.rewards })),
    ]);
    setCard({ name: me.member.name, balance: points.spendableBalance, qrPayload: id.qrPayload, lookupCode: id.lookupCode, rewards: catalog.catalog });
    setStep("card");
  }

  useEffect(() => {
    if (!program || !token) return;
    loadCard(token, program).catch((e) => {
      if (e.status === 401) { localStorage.removeItem(tokenKey); setToken(null); setStep("start"); }
      else setError(e.message);
    });
  }, [program, token]);

  async function sendCode(event: React.FormEvent) {
    event.preventDefault();
    if (!program) return;
    setBusy(true); setError(""); setDevCode("");
    try {
      const body = method === "sms" ? { phone: contact } : { email: contact };
      const result = await api<{ code?: string }>(method === "sms" ? "/auth/phone/request-code" : "/auth/request-code",
        { method: "POST", body: JSON.stringify(body), tenantId: program.tenantId });
      if (result.code) setDevCode(result.code); // Only returned by development servers.
      setStep("code");
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }

  async function verify(event: React.FormEvent) {
    event.preventDefault();
    if (!program) return;
    setBusy(true); setError("");
    try {
      const body = method === "sms" ? { phone: contact, code, deviceLabel: "Join page" } : { email: contact, code, deviceLabel: "Join page" };
      const result = await api<{ token: string }>(method === "sms" ? "/auth/phone/verify-code" : "/auth/verify-code",
        { method: "POST", body: JSON.stringify(body), tenantId: program.tenantId });
      localStorage.setItem(tokenKey, result.token);
      setToken(result.token);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }

  async function saveName(event: React.FormEvent) {
    event.preventDefault();
    if (!program || !token) return;
    setBusy(true); setError("");
    try {
      await api("/me/profile", { method: "PATCH", body: JSON.stringify({ name }), token });
      await loadCard(token, program);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }

  async function addToWallet(kind: "apple" | "google") {
    if (!token) return;
    setWalletBusy(true); setError("");
    try {
      const links = await api<{ apple: string | null; google: string | null }>("/me/wallet", { token });
      const url = links[kind];
      if (!url) throw new Error("Wallet cards aren't available here yet.");
      location.href = url;
    } catch (e: any) { setError(e.message); } finally { setWalletBusy(false); }
  }

  if (fatal) return <><h1>Rewards</h1><p className="lede">{fatal}</p></>;
  if (!program) return <p className="loading">Loading…</p>;

  if (step === "card" && card) {
    const next = card.rewards.filter((r) => r.points > card.balance).sort((a, b) => a.points - b.points)[0];
    const ready = card.rewards.filter((r) => r.points <= card.balance);
    return (
      <>
        <section className="pass" aria-label="Your member card">
          <div className="pass-top"><span>{program.name}</span><span>Rewards</span></div>
          <p className="pass-name">{card.name}</p>
          <p className="pass-balance">{fmt(card.balance)}<span>points</span></p>
          <div className="qr">
            <QRCodeSVG value={card.qrPayload} size={220} level="M" marginSize={0} title="Show this to staff" />
            <code>{card.lookupCode}</code>
          </div>
        </section>
        {program.wallet && (appleDevice ? program.wallet.apple : program.wallet.google) && (
          <button type="button" className="wallet" disabled={walletBusy} onClick={() => addToWallet(appleDevice ? "apple" : "google")}>
            <span className="wallet-mark" aria-hidden="true" />
            {walletBusy ? "Opening…" : appleDevice ? "Add to Apple Wallet" : "Add to Google Wallet"}
          </button>
        )}
        {error && <p className="error wallet-error">{error}</p>}
        <div className="card">
          {ready.length
            ? <p className="next"><strong>Ready now:</strong> {ready.map((r) => r.name).join(", ")}. Ask staff to redeem.</p>
            : next
              ? <>
                  <p className="next">{fmt(next.points - card.balance)} points to <strong>{next.name}</strong></p>
                  <div className="bar" aria-hidden="true"><i style={{ width: `${Math.min(100, (card.balance / next.points) * 100)}%` }} /></div>
                </>
              : null}
        </div>
        <div className="card">
          <p className="label">Rewards</p>
          <RewardList rewards={card.rewards} balance={card.balance} />
        </div>
        <p className="note">Show this card when you pay to earn {program.pointsPerDollar} point per $1. {program.wallet && (appleDevice ? program.wallet.apple : program.wallet.google) ? "Your wallet card updates on its own when your points change." : "Save this page to your home screen to keep it handy."}</p>
        <p className="foot">Powered by Tenvo</p>
      </>
    );
  }

  return (
    <>
      <Brand program={program} />
      {step === "start" && (
        <>
          <h1>Join {program.name} Rewards</h1>
          <p className="lede">Earn {program.pointsPerDollar} point for every $1. Free to join.</p>
          <div className="card"><RewardList rewards={program.rewards} /></div>
          <form onSubmit={sendCode}>
            <label>
              {method === "sms" ? "Mobile number" : "Email"}
              <input
                key={method}
                type={method === "sms" ? "tel" : "email"}
                inputMode={method === "sms" ? "tel" : "email"}
                autoComplete={method === "sms" ? "tel" : "email"}
                placeholder={method === "sms" ? "(714) 555-0123" : "you@example.com"}
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                required
              />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button disabled={busy || !contact.trim()}>{busy ? "Sending…" : method === "sms" ? "Text me a code" : "Email me a code"}</button>
            {program.signIn.sms && (
              <button type="button" className="link" onClick={() => { setMethod(method === "sms" ? "email" : "sms"); setContact(""); setError(""); }}>
                {method === "sms" ? "Use email instead" : "Use my phone instead"}
              </button>
            )}
          </form>
          <p className="note">{method === "sms"
            ? "We text you a one-time code to sign in. Message and data rates may apply."
            : "We email you a one-time code to sign in."}</p>
        </>
      )}
      {step === "code" && (
        <>
          <h1>Enter your code</h1>
          <p className="lede">We sent it to {contact}.</p>
          <form onSubmit={verify}>
            <label>
              Code
              <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={10} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required autoFocus />
            </label>
            {devCode && <p className="note">Development code: {devCode}</p>}
            {error && <p className="error" role="alert">{error}</p>}
            <button disabled={busy || code.length < 4}>{busy ? "Checking…" : "Continue"}</button>
            <button type="button" className="link" onClick={() => { setStep("start"); setCode(""); setError(""); }}>Change {method === "sms" ? "number" : "email"}</button>
          </form>
        </>
      )}
      {step === "name" && (
        <>
          <h1>What's your name?</h1>
          <p className="lede">So staff know who they're helping.</p>
          <form onSubmit={saveName}>
            <label>
              Name
              <input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={80} required autoFocus />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button disabled={busy || name.trim().length < 2}>{busy ? "Saving…" : "Get my card"}</button>
          </form>
        </>
      )}
    </>
  );
}

createRoot(document.getElementById("join")!).render(<App />);
