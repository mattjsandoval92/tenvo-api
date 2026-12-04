/* A business's public face for the staff app and member page: its name, its words and its colour,
   read from the public config at /api/tenant/:slug. The colour is used on the one main action only,
   and only when its text colour is readable on it; otherwise Tenvo indigo is used. */
import { useEffect, useState, type CSSProperties } from "react";

type Colors = { primary?: string; onPrimary?: string; background?: string; text?: string };
export type BusinessBrand = {
  name: string;
  operatingMode: "loyalty" | "club";
  /** The business's word for its member card, e.g. "Hammer Card". */
  pass: string;
  colors: Colors;
};

const hex = (value?: string) => (value && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined);
function luminance(color: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

/** CSS variables for `.tv-btn--business`, the business mark and the business band. Unreadable pairs fall back to Tenvo's own. */
export function brandStyle(brand?: BusinessBrand): CSSProperties {
  const vars: Record<string, string> = {};
  const primary = hex(brand?.colors.primary), onPrimary = hex(brand?.colors.onPrimary);
  if (primary && onPrimary && contrast(primary, onPrimary) >= 4.5) {
    vars["--tv-business-action"] = primary;
    vars["--tv-on-business-action"] = onPrimary;
  }
  const band = hex(brand?.colors.background), bandText = hex(brand?.colors.text);
  if (band && bandText && contrast(band, bandText) >= 4.5) {
    vars["--tv-band"] = band;
    vars["--tv-band-text"] = bandText;
    // The eyebrow uses the brand colour when it reads on the band, the band's text colour otherwise.
    vars["--tv-band-accent"] = primary && contrast(primary, band) >= 4.5 ? primary : bandText;
  }
  return vars as CSSProperties;
}

export function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "T").slice(0, 2)).toUpperCase();
}

/** Loads the business by its link name. `undefined` while loading, `null` if there is no such business. */
export function useBusinessBrand(slug: string | null | undefined) {
  const [brand, setBrand] = useState<BusinessBrand | null>();
  useEffect(() => {
    if (!slug) { setBrand(null); return; }
    let live = true;
    setBrand(undefined);
    fetch(`/api/tenant/${encodeURIComponent(slug)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((c) => {
        if (!live) return;
        if (!c?.name) { setBrand(null); return; }
        const pass = typeof c.vocabulary?.pass === "string" && c.vocabulary.pass.trim() && c.vocabulary.pass.trim() !== "pass" ? c.vocabulary.pass.trim() : "member card";
        setBrand({ name: c.name, operatingMode: c.operating_mode === "club" ? "club" : "loyalty", pass, colors: c.brand_tokens?.colors ?? {} });
      })
      .catch(() => { if (live) setBrand(null); });
    return () => { live = false; };
  }, [slug]);
  return brand;
}
