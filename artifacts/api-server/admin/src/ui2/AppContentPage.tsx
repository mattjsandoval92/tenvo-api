/* v2 App content: the look of the business's member app (colours, type, shape, artwork) with a live
   phone preview. Same draft → publish flow and contrast rules as before (/api/admin/tenant/*). */
import { useEffect, useMemo, useState, type ChangeEvent, type CSSProperties } from "react";
import { Download, ImagePlus } from "lucide-react";
import { api } from "../api";
import { Badge, Button, Card, LoadingRows, Message, Segmented, TextArea, errorText } from "./index";
import "./brand.css";

type ColorKey = "primary" | "secondary" | "success" | "background" | "surface" | "text" | "mutedText" | "foundationBlack" | "foundationWhite";
type Colors = Record<ColorKey | "onPrimary", string>;
type AssetKind = "logoMark" | "logoWord" | "passArt" | "heroImage";
type Brand = { colors: Colors; fonts: { display: string; body: string }; radius: string; cardRadius: string; assets: Partial<Record<AssetKind, { url: string; variants?: Record<string, string> }>> };
type Failure = { foreground: string; background: string; ratio: number; required: number; usage: string };
type Preview = { name: string; draft: Brand; published: Brand; configVersion: number; contrastFailures: Failure[] };

const colorFields: Array<[ColorKey, string, string]> = [
  ["primary", "Primary", "Buttons and highlights"], ["secondary", "Secondary", "Accents"], ["success", "Success", "Confirmations"],
  ["background", "Background", "Behind everything"], ["surface", "Surface", "Cards"], ["text", "Text", "Body copy"],
  ["mutedText", "Muted text", "Labels and hints"], ["foundationBlack", "Black", "Dark base"], ["foundationWhite", "White", "Light base"],
];
const FONTS = ["Switzer", "Anton", "Inter", "Playfair Display", "Space Mono"];
const RADII = [{ value: "none", label: "None" }, { value: "sm", label: "S" }, { value: "md", label: "M" }, { value: "lg", label: "L" }, { value: "xl", label: "XL" }];
const radiusPx: Record<string, number> = { none: 0, sm: 4, md: 8, lg: 16, xl: 24 };
const ASSETS: Array<[AssetKind, string, string]> = [
  ["logoMark", "Logo mark", "Square symbol, used small"], ["logoWord", "Wordmark", "Your name as a logo"],
  ["passArt", "Pass artwork", "Background of the member pass"], ["heroImage", "Hero image", "Top of the home screen"],
];
const PRESETS: Array<{ name: string; colors: Partial<Omit<Colors, "onPrimary">> }> = [
  { name: "Dark and bold", colors: { primary: "#FF5A36", secondary: "#FBBF24", background: "#09090B", surface: "#18181B", text: "#FAFAFA", mutedText: "#A1A1AA" } },
  { name: "Light and clean", colors: { primary: "#2563EB", secondary: "#0F766E", background: "#F8FAFC", surface: "#FFFFFF", text: "#0F172A", mutedText: "#475569" } },
  { name: "Warm and muted", colors: { primary: "#8C4A2F", secondary: "#657153", background: "#F7F1E7", surface: "#FFFDF8", text: "#352D28", mutedText: "#6D5F56" } },
];
const linear = (v: number) => { const n = v / 255; return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; };
function contrast(fg: string, bg: string) {
  const lum = (hex: string) => { const [r, g, b] = [1, 3, 5].map((o) => linear(Number.parseInt(hex.slice(o, o + 2), 16))); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  const a = lum(fg), b = lum(bg); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
const same = (a?: Brand, b?: Brand) => JSON.stringify(a) === JSON.stringify(b);

function PhonePreview({ brand, businessName }: { brand: Brand; businessName?: string }) {
  const style = {
    "--preview-primary": brand.colors.primary, "--preview-secondary": brand.colors.secondary, "--preview-success": brand.colors.success,
    "--preview-bg": brand.colors.background, "--preview-surface": brand.colors.surface, "--preview-text": brand.colors.text,
    "--preview-muted": brand.colors.mutedText, "--preview-on-primary": brand.colors.onPrimary,
    "--preview-radius": `${radiusPx[brand.radius] ?? 8}px`, "--preview-card-radius": `${radiusPx[brand.cardRadius] ?? 16}px`,
    "--preview-display": brand.fonts.display, "--preview-body": brand.fonts.body,
  } as CSSProperties;
  return <div className="phone-preview" style={style}>
    <div className="phone-notch" />
    <div className="phone-content">
      {brand.assets.logoWord?.url ? <img className="preview-logo" src={brand.assets.logoWord.url} alt="" /> : <strong className="preview-wordmark">{(businessName || "Your business").toUpperCase()}</strong>}
      <p>Welcome back</p>
      <h3>Your membership, ready when you are.</h3>
      <div className="preview-pass" style={brand.assets.passArt?.url ? { backgroundImage: `linear-gradient(135deg, transparent, rgb(0 0 0 / 25%)), url(${brand.assets.passArt.url})` } : undefined}>
        <small>MEMBER PASS</small><strong>{(businessName || "Your business").toUpperCase()}</strong><span>ACTIVE</span>
      </div>
      <div className="preview-tier"><span>Current tier</span><strong>Founding Member</strong><small>3 benefits available</small></div>
      <span className="preview-cta">View my pass</span>
    </div>
  </div>;
}

export function AppContentPage({ businessName }: { businessName?: string }) {
  const [preview, setPreview] = useState<Preview>();
  const [saved, setSaved] = useState<Brand>(); // the draft as last saved on the server
  const [draft, setDraft] = useState<Brand>();
  const [failures, setFailures] = useState<Failure[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [showOverride, setShowOverride] = useState(false);

  async function load() {
    const data = await api<Preview>("/api/admin/tenant/preview");
    setPreview(data); setSaved(data.draft); setDraft(data.draft); setFailures(data.contrastFailures);
  }
  useEffect(() => { load().catch((e) => setLoadError(errorText(e))); }, []);
  const unpublished = useMemo(() => !!preview && !!draft && !same(draft, preview.published), [draft, preview]);
  const unsaved = !!draft && !same(draft, saved);

  async function save(next = draft) {
    if (!next) return false;
    const result = await api<{ draft: Brand; contrastFailures: Failure[] }>("/api/admin/tenant/preview", { method: "PATCH", body: JSON.stringify(next) });
    setSaved(result.draft); setDraft(result.draft); setFailures(result.contrastFailures);
    return true;
  }
  const run = async (fn: () => Promise<string>) => {
    setBusy(true); setMsg(null);
    try { setMsg({ ok: true, text: await fn() }); } catch (e) {
      const typed = e as Error & { payload?: { error?: string; failures?: Failure[] } };
      if (typed.payload?.error === "BRAND_CONTRAST_FAILED") { setFailures(typed.payload.failures ?? []); setShowOverride(true); }
      setMsg({ ok: false, text: errorText(e) });
    } finally { setBusy(false); }
  };
  // Publishing saves any unsaved edits first, so what you see is what goes live.
  const publish = (overrideContrast = false) => run(async () => {
    if (unsaved) await save();
    const r = await api<{ configVersion: number }>("/api/admin/tenant/publish", { method: "POST", body: JSON.stringify({ overrideContrast, overrideReason }) });
    await load(); setShowOverride(false); setOverrideReason("");
    return `Published. Members see it the next time they open the app (version ${r.configVersion}).`;
  });
  const discard = () => run(async () => { await api("/api/admin/tenant/discard", { method: "POST", body: "{}" }); await load(); return "Changes discarded. The app is unchanged."; });
  async function upload(kind: AssetKind, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; e.target.value = ""; if (!file) return;
    if (file.size > 5 * 1024 * 1024) { setMsg({ ok: false, text: "That file is over 5 MB. Export a smaller one and try again." }); return; }
    await run(async () => {
      if (unsaved) await save();
      const body = new FormData(); body.append(kind, file);
      const response = await fetch("/api/admin/assets", { method: "POST", credentials: "include", body });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message ?? "Upload failed. Try a PNG, JPEG, WebP or SVG under 5 MB.");
      setSaved(payload.draft); setDraft(payload.draft);
      return `${ASSETS.find(([k]) => k === kind)![1]} added to your draft.`;
    });
  }
  async function appIcons(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; e.target.value = ""; if (!file) return;
    await run(async () => {
      const body = new FormData(); body.append("appIcon", file);
      const response = await fetch("/api/admin/assets/app-icon", { method: "POST", credentials: "include", body });
      if (!response.ok) { const p = await response.json().catch(() => ({})); throw new Error(p.message ?? "Icon generation failed. Use an exact 1024×1024 PNG."); }
      const url = URL.createObjectURL(await response.blob());
      const a = document.createElement("a"); a.href = url; a.download = "tenvo-app-icon-assets.zip"; a.click(); URL.revokeObjectURL(url);
      return "Icon and splash files downloaded. Using them needs a new app build.";
    });
  }

  if (loadError && !draft) return <Message>{loadError}</Message>;
  if (!draft || !preview) return <LoadingRows label="Loading app content" />;
  const set = (patch: Partial<Brand>) => setDraft({ ...draft, ...patch });

  return <div className="tv-brand">
    <div className={`tv-brand__bar${unpublished ? " is-draft" : ""}`} role="status">
      <span><span className="tv-label">{unpublished ? "Unpublished changes" : "Everything is published"}</span><span className="tv-meta tv-faint">{unpublished ? "Only this preview shows them until you publish." : `Live version ${preview.configVersion}.`}</span></span>
      <span className="tv-form__actions">
        {unsaved && <Button size="sm" disabled={busy} onClick={() => run(async () => { await save(); return "Draft saved."; })}>Save draft</Button>}
        {unpublished && <Button size="sm" variant="ghost" disabled={busy} onClick={discard}>Discard</Button>}
        <Button size="sm" variant="primary" disabled={busy || !unpublished} onClick={() => publish()}>{busy ? "Working…" : "Publish"}</Button>
      </span>
    </div>
    {msg && <Message tone={msg.ok ? "ok" : "error"}>{msg.text}</Message>}
    {failures.length > 0 && <div className="tv-confirm" role="alert">
      <span className="tv-label">Some colours are hard to read together</span>
      {failures.map((f) => <span key={`${f.foreground}-${f.background}-${f.usage}`} className="tv-body-sm">{f.usage ? `${f.usage}: ` : ""}{f.foreground} on {f.background} is {f.ratio}:1, needs {f.required}:1.</span>)}
    </div>}
    {showOverride && <Card title="Publish anyway">
      <div className="tv-form">
        <TextArea label="Why is this exception needed?" value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} help="At least 10 characters. Saved in the audit log." rows={3} />
        <div className="tv-form__actions"><Button size="sm" variant="ghost" onClick={() => setShowOverride(false)}>Cancel</Button><Button size="sm" variant="primary" disabled={overrideReason.trim().length < 10 || busy} onClick={() => publish(true)}>Publish with this reason</Button></div>
      </div>
    </Card>}

    <div className="tv-brand__layout">
      <div className="tv-brand__controls">
        <Card title="Start from a style">
          <div className="tv-presets">{PRESETS.map((p) => <button key={p.name} type="button" className="tv-preset" onClick={() => set({ colors: { ...draft.colors, ...p.colors } })}>
            <span className="tv-preset__swatches" aria-hidden>{Object.values(p.colors).slice(0, 4).map((c) => <i key={c} style={{ background: c }} />)}</span><span className="tv-label">{p.name}</span>
          </button>)}</div>
        </Card>

        <Card title="Colours">
          <div className="tv-colors">{colorFields.map(([key, label, hint]) => {
            const against = key === "text" || key === "mutedText" ? draft.colors.background : draft.colors.text;
            const ratio = contrast(draft.colors[key], against);
            return <label key={key} className="tv-color">
              <input type="color" className="tv-color__swatch" value={draft.colors[key]} aria-label={`${label} colour`} onChange={(e) => set({ colors: { ...draft.colors, [key]: e.target.value.toUpperCase() } })} />
              <span className="tv-color__text"><span className="tv-label">{label}</span><span className="tv-meta tv-faint">{hint}</span></span>
              <input className="tv-color__hex" value={draft.colors[key]} aria-label={`${label} hex`} maxLength={7} onChange={(e) => /^#[0-9a-f]{6}$/i.test(e.target.value) && set({ colors: { ...draft.colors, [key]: e.target.value.toUpperCase() } })} />
              {ratio < 4.5 ? <Badge tone="warning">{ratio.toFixed(1)}:1</Badge> : <Badge tone="success">{ratio.toFixed(1)}:1</Badge>}
            </label>;
          })}
            <div className="tv-color tv-color--auto"><span className="tv-color__swatch" style={{ background: draft.colors.onPrimary }} aria-hidden /><span className="tv-color__text"><span className="tv-label">Text on primary</span><span className="tv-meta tv-faint">Picked automatically for contrast</span></span><span className="tv-color__hex">{draft.colors.onPrimary}</span></div>
          </div>
        </Card>

        <Card title="Type and shape">
          <div className="tv-form">
            <div className="tv-form__row">
              <label className="tv-field"><span className="tv-field__label">Headings</span><select className="tv-field__control tv-select" value={draft.fonts.display} onChange={(e) => set({ fonts: { ...draft.fonts, display: e.target.value } })}>{FONTS.map((f) => <option key={f}>{f}</option>)}</select></label>
              <label className="tv-field"><span className="tv-field__label">Body text</span><select className="tv-field__control tv-select" value={draft.fonts.body} onChange={(e) => set({ fonts: { ...draft.fonts, body: e.target.value } })}>{FONTS.map((f) => <option key={f}>{f}</option>)}</select></label>
            </div>
            <div className="tv-field"><span className="tv-field__label">Button corners</span><Segmented label="Button corners" value={draft.radius} onChange={(radius) => set({ radius })} options={RADII} /></div>
            <div className="tv-field"><span className="tv-field__label">Card corners</span><Segmented label="Card corners" value={draft.cardRadius} onChange={(cardRadius) => set({ cardRadius })} options={RADII} /></div>
          </div>
        </Card>

        <Card title="Artwork">
          <div className="tv-assets">{ASSETS.map(([kind, label, hint]) => {
            const url = draft.assets[kind]?.url;
            return <label key={kind} className="tv-asset">
              <span className="tv-asset__thumb">{url ? <img src={url} alt="" /> : <ImagePlus size={22} aria-hidden />}</span>
              <span className="tv-asset__text"><span className="tv-label">{label}</span><span className="tv-meta tv-faint">{url ? "Tap to replace" : hint}</span></span>
              <input type="file" className="tv-asset__input" accept=".png,.jpg,.jpeg,.webp,.svg" disabled={busy} onChange={(e) => upload(kind, e)} />
            </label>;
          })}</div>
          <p className="tv-meta tv-faint tv-pad">PNG, JPEG, WebP or SVG, up to 5 MB.</p>
          {(draft.assets.logoMark?.url || draft.assets.logoWord?.url) && <div className="tv-logo-check" aria-label="Logos on light and dark">
            {(["logoMark", "logoWord"] as AssetKind[]).flatMap((k) => draft.assets[k]?.url ? [<span key={`${k}l`} className="is-light"><img src={draft.assets[k]!.url} alt="" /></span>, <span key={`${k}d`} className="is-dark"><img src={draft.assets[k]!.url} alt="" /></span>] : [])}
          </div>}
        </Card>

        <Card title="App icon files">
          <div className="tv-manage"><div>
            <span><span className="tv-label">Generate icon and splash files</span><span className="tv-meta tv-faint">Upload an exact 1024×1024 PNG to download iOS and Android files. Using them needs a new app build.</span></span>
            <label className="tv-btn tv-btn--secondary tv-btn--sm tv-filebtn"><Download size={16} aria-hidden />Upload PNG<input type="file" className="tv-asset__input" accept="image/png,.png" disabled={busy} onChange={appIcons} /></label>
          </div></div>
        </Card>
      </div>
      <div className="tv-brand__preview" aria-label="Phone preview">
        <span className="tv-meta tv-faint">{unpublished ? "Preview of your changes" : "What members see"}</span>
        <PhonePreview brand={draft} businessName={businessName} />
      </div>
    </div>
  </div>;
}
