/* Pilot kit: the counter sign guests scan to join, and the card staff keep by the register.
   Opens over the dashboard as a print preview; printing hides everything else on the page. */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Printer, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Button, Segmented } from "./index";
import "./print.css";

export type PrintBrand = { primary: string; onPrimary: string; background: string; surface: string; text: string; mutedText: string; logoUrl: string | null };
export type PrintKind = "sign" | "card";
type Props = {
  business: { name: string; brand: PrintBrand };
  joinUrl: string;
  rewards: Array<{ name: string; points: number; active: boolean }>;
  pointsPerDollar: number;
  /** True when staff type the check total in Tenvo; false when the register sends checks itself. */
  earnByHand?: boolean;
  initial?: PrintKind;
  onClose: () => void;
};

/** Up to four rewards, cheapest first, so the sign shows how soon a guest gets something. */
export function signRewards(rewards: Props["rewards"]) {
  return rewards.filter((r) => r.active).sort((a, b) => a.points - b.points).slice(0, 4);
}

export function PrintKit({ business, joinUrl, rewards, pointsPerDollar, earnByHand = false, initial = "sign", onClose }: Props) {
  const [kind, setKind] = useState<PrintKind>(initial);
  useEffect(() => {
    document.body.classList.add("tv-printing");
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { document.body.classList.remove("tv-printing"); window.removeEventListener("keydown", onKey); };
  }, [onClose]);

  return createPortal(<div className="tv tv-light tv-print" role="dialog" aria-modal="true" aria-label="Print preview">
    <div className="tv-print-bar">
      <Segmented label="What to print" value={kind} onChange={(v) => setKind(v as PrintKind)} options={[{ value: "sign", label: "Counter sign" }, { value: "card", label: "Staff card" }]} />
      <p>{kind === "sign" ? "Letter size. Print one for the counter and one by the door." : "Prints on letter paper. Cut on the dashed line and keep it by the register."}</p>
      <Button variant="primary" icon={<Printer size={16} aria-hidden />} onClick={() => window.print()}>Print</Button>
      <Button variant="ghost" aria-label="Close preview" icon={<X size={16} aria-hidden />} onClick={onClose} />
    </div>
    <div className="tv-print-stage">
      {kind === "sign"
        ? <CounterSign business={business} joinUrl={joinUrl} rewards={signRewards(rewards)} pointsPerDollar={pointsPerDollar} />
        : <StaffCard business={business} earnByHand={earnByHand} />}
    </div>
  </div>, document.body);
}

function CounterSign({ business, joinUrl, rewards, pointsPerDollar }: Pick<Props, "business" | "joinUrl" | "rewards" | "pointsPerDollar">) {
  const b = business.brand;
  return <article className="tv-sign" style={{ ["--sign-primary" as string]: b.primary, ["--sign-on" as string]: b.onPrimary, ["--sign-text" as string]: "#111" }}>
    <header className="tv-sign-top">
      {b.logoUrl ? <img src={b.logoUrl} alt={business.name} /> : <span>{business.name}</span>}
    </header>
    <h1>Join our rewards</h1>
    <p className="tv-sign-earn">{pointsPerDollar === 1 ? "1 point for every $1" : `${pointsPerDollar} points for every $1`}</p>
    <div className="tv-sign-qr"><QRCodeSVG value={joinUrl} size={320} level="M" marginSize={0} title={`Scan to join ${business.name} rewards`} /></div>
    <p className="tv-sign-scan">Scan with your phone camera. It's free.</p>
    {rewards.length > 0 && <ul className="tv-sign-rewards">
      {rewards.map((r) => <li key={r.name}><strong>{r.points.toLocaleString()}</strong><span>{r.name}</span></li>)}
    </ul>}
    <footer>Already a member? Show your card at the register.</footer>
  </article>;
}

function StaffCard({ business, earnByHand }: Pick<Props, "business" | "earnByHand">) {
  return <article className="tv-staffcard">
    <header><span>{business.name}</span><h1>Rewards at the register</h1></header>
    {earnByHand ? <ol>
      <li><strong>Find a member.</strong> Open Loyalty in Tenvo. Scan their card, or type the 4-digit staff code on it, or their phone number.</li>
      <li><strong>Add points.</strong> Type the check total before tax and tip, and the check number. Tap Add points.</li>
      <li><strong>Redeem.</strong> Tap Redeem next to a reward marked Ready now, then Confirm. Ring the item at $0.</li>
      <li><strong>Next guest.</strong> Tap Next guest to clear the screen.</li>
    </ol> : <ol>
      <li><strong>Earn.</strong> Add the guest to the check by phone number before you close it. Points go on when it's paid.</li>
      <li><strong>Find a member.</strong> Open Loyalty in Tenvo. Scan their card, or type the 4-digit staff code on it, or their phone number.</li>
      <li><strong>Redeem.</strong> Tap Redeem next to a reward marked Ready now, then Confirm. Ring the item at $0.</li>
      <li><strong>Next guest.</strong> Tap Next guest to clear the screen.</li>
    </ol>}
    <section>
      <h2>New guest?</h2>
      <p>Point them to the QR sign. They join in a minute with a text code and get their card right away.</p>
      <h2>Code not found?</h2>
      <p>Look them up by phone number instead. Still nothing? They haven't joined here yet: point them to the sign.</p>
      <h2>{earnByHand ? "Typed the wrong total?" : "Points missing?"}</h2>
      <p>{earnByHand ? "Tap Undo right away, then add it again. After 15 minutes, ask a manager." : "Ask a manager. Managers can add points from Adjust balance with a reason."}</p>
    </section>
  </article>;
}
