// Stripe minor-unit handling. Amounts from the API are integers in the currency's Stripe minor unit.
const ZERO_DECIMAL = new Set(["BIF","CLP","DJF","GNF","JPY","KMF","KRW","MGA","PYG","RWF","VND","VUV","XAF","XOF","XPF"]);
// Stripe exception: ISK and UGX are zero-decimal in ISO 4217 but Stripe represents them with 2 decimals.
const STRIPE_TWO_DECIMAL_EXCEPTIONS = new Set(["ISK","UGX"]);
const THREE_DECIMAL = new Set(["BHD","JOD","KWD","OMR","TND"]);

export function minorUnitExponent(currency: string): number {
  const c = currency.toUpperCase();
  if (STRIPE_TWO_DECIMAL_EXCEPTIONS.has(c)) return 2;
  if (ZERO_DECIMAL.has(c)) return 0;
  if (THREE_DECIMAL.has(c)) return 3;
  return 2;
}

export function formatMinor(amount: number | null, currency: string): string {
  if (amount === null || !Number.isFinite(amount)) return "Unknown";
  const exp = minorUnitExponent(currency);
  const value = amount / 10 ** exp;
  const code = currency.toUpperCase();
  try {
    // ISK/UGX display without fraction digits per ISO; amounts are still divided by 100.
    return new Intl.NumberFormat(undefined, { style: "currency", currency: code, currencyDisplay: "narrowSymbol" }).format(value);
  } catch {
    return `${value.toFixed(exp)} ${code}`;
  }
}

export const utcDate = (iso: string) => new Date(iso).toISOString().slice(0, 10);
export const utcDateTime = (iso: string) => { const d = new Date(iso).toISOString(); return `${d.slice(0, 10)} ${d.slice(11, 16)} UTC`; };

/** Only https links on Stripe-owned hosts (dashboard, hosted invoice, receipt) are rendered. */
export function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    return host === "stripe.com" || host.endsWith(".stripe.com") ? u.href : null;
  } catch { return null; }
}
