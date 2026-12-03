import { useEffect, useMemo, useState, type ChangeEvent, type CSSProperties } from "react";
import { api } from "./api";

type ColorKey = "primary" | "secondary" | "success" | "background" | "surface" | "text" | "mutedText" | "foundationBlack" | "foundationWhite";
type Colors = Record<ColorKey | "onPrimary", string>;
type AssetKind = "logoMark" | "logoWord" | "passArt" | "heroImage";
type Brand = {
  colors: Colors;
  fonts: { display: string; body: string };
  radius: string;
  cardRadius: string;
  assets: Partial<Record<AssetKind, { url: string; variants?: Record<string, string> }>>;
};
type Failure = { foreground: string; background: string; ratio: number; required: number; usage: string };
type Preview = {
  name: string;
  draft: Brand;
  published: Brand;
  configVersion: number;
  contrastFailures: Failure[];
};

const colorFields: Array<[ColorKey, string]> = [
  ["primary", "Primary"],
  ["secondary", "Secondary"],
  ["success", "Success"],
  ["background", "Background"],
  ["surface", "Surface"],
  ["text", "Text"],
  ["mutedText", "Muted text"],
  ["foundationBlack", "Foundation black"],
  ["foundationWhite", "Foundation white"],
];
const fonts = ["Switzer", "Anton", "Inter", "Playfair Display", "Space Mono"];
const radii = ["none", "sm", "md", "lg", "xl"];
const radiusPx: Record<string, number> = { none: 0, sm: 4, md: 8, lg: 16, xl: 24 };
const presets: Array<{ name: string; colors: Partial<Omit<Colors, "onPrimary">> }> = [
  { name: "Dark and bold", colors: { primary: "#FF5A36", secondary: "#FBBF24", background: "#09090B", surface: "#18181B", text: "#FAFAFA", mutedText: "#A1A1AA" } },
  { name: "Light and clean", colors: { primary: "#2563EB", secondary: "#0F766E", background: "#F8FAFC", surface: "#FFFFFF", text: "#0F172A", mutedText: "#475569" } },
  { name: "Warm and muted", colors: { primary: "#8C4A2F", secondary: "#657153", background: "#F7F1E7", surface: "#FFFDF8", text: "#352D28", mutedText: "#6D5F56" } },
];

function linear(value: number) {
  const n = value / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

function contrast(foreground: string, background: string) {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((offset) => linear(Number.parseInt(hex.slice(offset, offset + 2), 16)));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function ThemePreview({ brand, businessName }: { brand: Brand; businessName?: string }) {
  const style = {
    "--preview-primary": brand.colors.primary,
    "--preview-secondary": brand.colors.secondary,
    "--preview-success": brand.colors.success,
    "--preview-bg": brand.colors.background,
    "--preview-surface": brand.colors.surface,
    "--preview-text": brand.colors.text,
    "--preview-muted": brand.colors.mutedText,
    "--preview-on-primary": brand.colors.onPrimary,
    "--preview-radius": `${radiusPx[brand.radius] ?? 8}px`,
    "--preview-card-radius": `${radiusPx[brand.cardRadius] ?? 16}px`,
    "--preview-display": brand.fonts.display,
    "--preview-body": brand.fonts.body,
  } as CSSProperties;
  return (
    <div className="phone-preview" style={style}>
      <div className="phone-notch" />
      <div className="phone-content">
        {brand.assets.logoWord?.url ? <img className="preview-logo" src={brand.assets.logoWord.url} alt="" /> : <strong className="preview-wordmark">TENVO</strong>}
        <p>Welcome back</p>
        <h3>Your membership, ready when you are.</h3>
        <div className="preview-pass" style={brand.assets.passArt?.url ? { backgroundImage: `linear-gradient(135deg, transparent, rgb(0 0 0 / 25%)), url(${brand.assets.passArt.url})` } : undefined}>
          <small>MEMBER PASS</small><strong>{(businessName || "Your business").toUpperCase()}</strong><span>ACTIVE</span>
        </div>
        <div className="preview-tier"><span>Current tier</span><strong>Founding Member</strong><small>3 benefits available</small></div>
        <button>View my pass</button>
      </div>
    </div>
  );
}

export function BrandPanel({ businessName }: { businessName?: string } = {}) {
  const [preview, setPreview] = useState<Preview>();
  const [draft, setDraft] = useState<Brand>();
  const [failures, setFailures] = useState<Failure[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [showOverride, setShowOverride] = useState(false);

  async function load() {
    const data = await api<Preview>("/api/admin/tenant/preview");
    setPreview(data); setDraft(data.draft); setFailures(data.contrastFailures);
  }
  useEffect(() => { load().catch((cause) => setError(cause.message)); }, []);
  const dirty = useMemo(() => preview && draft && JSON.stringify(draft) !== JSON.stringify(preview.published), [draft, preview]);

  async function save(next = draft) {
    if (!next) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await api<{ draft: Brand; contrastFailures: Failure[] }>("/api/admin/tenant/preview", { method: "PATCH", body: JSON.stringify(next) });
      setDraft(result.draft); setFailures(result.contrastFailures); setMessage("Draft saved.");
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  async function publish(overrideContrast = false) {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await api<{ configVersion: number }>("/api/admin/tenant/publish", {
        method: "POST",
        body: JSON.stringify({ overrideContrast, overrideReason }),
      });
      await load(); setShowOverride(false); setOverrideReason(""); setMessage(`Published version ${result.configVersion}.`);
    } catch (cause) {
      const typed = cause as Error & { payload?: { error?: string; failures?: Failure[] } };
      if (typed.payload?.error === "BRAND_CONTRAST_FAILED") {
        setFailures(typed.payload.failures ?? []); setShowOverride(true);
      }
      setError(typed.message);
    } finally { setBusy(false); }
  }

  async function discard() {
    setBusy(true); setError("");
    try { await api("/api/admin/tenant/discard", { method: "POST", body: "{}" }); await load(); setMessage("Draft discarded."); }
    catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  }

  async function uploadAsset(kind: AssetKind, event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const body = new FormData(); body.append(kind, file);
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/admin/assets", { method: "POST", credentials: "include", body });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message ?? "Upload failed.");
      setDraft(payload.draft); setMessage(`${kind} uploaded to the draft.`);
    } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  }

  async function generateAppIcons(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const body = new FormData(); body.append("appIcon", file);
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/admin/assets/app-icon", { method: "POST", credentials: "include", body });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.message ?? "Icon generation failed.");
      }
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = "tenvo-app-icon-assets.zip"; anchor.click();
      URL.revokeObjectURL(url);
      setMessage("Icon and splash ZIP generated. Applying it requires a rebuild and store submission.");
    } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  }

  if (!draft || !preview) return <section className="card"><p>{error || "Loading brand manager…"}</p></section>;
  return (
    <section className="brand-shell">
      {dirty && <div className="draft-banner"><div><strong>Unpublished draft</strong><span>Changes are visible only in this preview.</span></div><div><button onClick={discard} disabled={busy}>Discard</button><button className="primary" onClick={() => publish()} disabled={busy}>Publish</button></div></div>}
      {error && <p className="error notice">{error}</p>}
      {message && <p className="success notice">{message}</p>}
      <div className="brand-layout">
        <div className="brand-controls">
          <section className="card">
            <div className="card-heading"><div><p className="eyebrow">PRESETS</p><h2>Theme direction</h2></div><button className="primary" onClick={() => save()} disabled={busy}>Save draft</button></div>
            <div className="preset-grid">{presets.map((preset) => <button key={preset.name} onClick={() => {
              const next = { ...draft, colors: { ...draft.colors, ...preset.colors } }; setDraft(next);
            }}><span className="preset-swatches">{Object.values(preset.colors).slice(0, 4).map((value) => <i key={value} style={{ background: value }} />)}</span>{preset.name}</button>)}</div>
          </section>
          <section className="card">
            <p className="eyebrow">COLOR SYSTEM</p><h2>Brand colors</h2>
            <div className="color-grid">{colorFields.map(([key, label]) => {
              const background = key === "text" || key === "mutedText" ? draft.colors.background : draft.colors.text;
              const ratio = contrast(draft.colors[key], background);
              return <label className="color-field" key={key}><span>{label}</span><div><input type="color" value={draft.colors[key]} onChange={(event) => setDraft({ ...draft, colors: { ...draft.colors, [key]: event.target.value.toUpperCase() } })} /><input value={draft.colors[key]} onChange={(event) => /^#[0-9a-f]{6}$/i.test(event.target.value) && setDraft({ ...draft, colors: { ...draft.colors, [key]: event.target.value.toUpperCase() } })} /></div><small className={ratio < 4.5 ? "text-danger" : ""}>{ratio.toFixed(2)}:1 {ratio < 4.5 ? "· Check contrast" : "· Pass"}</small></label>;
            })}</div>
            <label className="color-field"><span>On primary · auto</span><div><input type="color" value={draft.colors.onPrimary} disabled /><input value={draft.colors.onPrimary} disabled /></div><small>Computed for best contrast</small></label>
          </section>
          <section className="card form-grid">
            <div><p className="eyebrow">TYPE & SHAPE</p><h2>Typography and radius</h2></div>
            <div className="two-col"><label>Display font<select value={draft.fonts.display} onChange={(e) => setDraft({ ...draft, fonts: { ...draft.fonts, display: e.target.value } })}>{fonts.map((font) => <option key={font}>{font}</option>)}</select></label><label>Body font<select value={draft.fonts.body} onChange={(e) => setDraft({ ...draft, fonts: { ...draft.fonts, body: e.target.value } })}>{fonts.map((font) => <option key={font}>{font}</option>)}</select></label></div>
            {[["Radius", "radius"], ["Card radius", "cardRadius"]].map(([label, key]) => <fieldset key={key}><legend>{label}</legend><div className="segment-control">{radii.map((radius) => <button className={draft[key as "radius" | "cardRadius"] === radius ? "selected" : ""} key={radius} onClick={() => setDraft({ ...draft, [key]: radius })}>{radius}</button>)}</div></fieldset>)}
          </section>
          <section className="card">
            <p className="eyebrow">ASSETS</p><h2>Brand artwork</h2>
            <div className="asset-grid">{(["logoMark", "logoWord", "passArt", "heroImage"] as AssetKind[]).map((kind) => <label className="asset-upload" key={kind}><span>{kind}</span><input type="file" accept=".png,.jpg,.jpeg,.webp,.svg" onChange={(event) => uploadAsset(kind, event)} /><small>PNG, JPEG, WebP or sanitized SVG · 5MB max</small></label>)}</div>
            <div className="logo-surfaces">{(["logoMark", "logoWord"] as AssetKind[]).flatMap((kind) => draft.assets[kind]?.url ? [<div className="light-logo" key={`${kind}-light`}><img src={draft.assets[kind]!.url} alt={`${kind} on light`} /></div>, <div className="dark-logo" key={`${kind}-dark`}><img src={draft.assets[kind]!.url} alt={`${kind} on dark`} /></div>] : [])}</div>
            <div className="subsection">
              <div><p className="eyebrow">APP ICON HANDOFF</p><h3>Generate native icon assets</h3><p className="muted">Upload an exact 1024×1024 PNG to download iOS, Android, and splash assets. Applying them requires a rebuild and store submission.</p></div>
              <label className="asset-upload"><span>1024×1024 app icon</span><input type="file" accept="image/png,.png" onChange={generateAppIcons} /></label>
            </div>
          </section>
          {failures.length > 0 && <section className="warning"><strong>Publish blocked by contrast</strong>{failures.map((failure) => <p key={`${failure.foreground}-${failure.background}`}>{failure.foreground} on {failure.background}: {failure.ratio}:1 (needs {failure.required}:1)</p>)}</section>}
          {showOverride && <section className="card override-card"><h3>Owner contrast override</h3><p className="muted">Give a specific reason. It will be recorded in the audit log.</p><textarea value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} placeholder="Why is this exception required?" /><button className="primary" disabled={overrideReason.trim().length < 10 || busy} onClick={() => publish(true)}>Publish with recorded override</button></section>}
        </div>
        <aside className="preview-column"><div className="preview-sticky"><p className="eyebrow">LIVE PHONE PREVIEW</p><ThemePreview brand={draft} businessName={businessName} /><small>Draft · Published v{preview.configVersion}</small></div></aside>
      </div>
    </section>
  );
}