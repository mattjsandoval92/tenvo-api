import { describe, expect, it } from "vitest";
import { formatMinor, minorUnitExponent, safeUrl } from "../admin/src/payments-format";

describe("payment currency presentation and safe links", () => {
  it("uses Stripe minor units rather than assuming all currencies have cents", () => {
    expect(minorUnitExponent("usd")).toBe(2);
    expect(minorUnitExponent("JPY")).toBe(0);
    expect(minorUnitExponent("KWD")).toBe(3);
    expect(minorUnitExponent("ISK")).toBe(2);
    expect(minorUnitExponent("UGX")).toBe(2);
    expect(formatMinor(12345, "USD")).toContain("123.45");
    expect(formatMinor(12345, "KWD")).toContain("12.345");
    expect(formatMinor(500, "JPY")).toContain("500");
  });
  it("shows unknown amounts distinctly from real zeros", () => {
    expect(formatMinor(null, "USD")).toBe("Unknown");
    expect(formatMinor(0, "USD")).not.toBe("Unknown");
  });
  it.each(["https://stripe.com.evil.example/receipt", "https://evil.example/receipt", "javascript:alert(1)", "http://dashboard.stripe.com/a", "https://user:pass@pay.stripe.com/a"])("rejects unsafe link %s", url => {
    expect(safeUrl(url)).toBeNull();
  });
  it.each(["https://dashboard.stripe.com/acct_synthetic/test/invoices/in_synthetic", "https://pay.stripe.com/receipts/synthetic", "https://invoice.stripe.com/i/synthetic"])("preserves safe Stripe link %s", url => {
    expect(safeUrl(url)).toBe(url);
  });
});
