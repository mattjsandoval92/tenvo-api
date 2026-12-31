/* Tenvo Service UI v2 — components. Each maps to a component in the Figma file
   "Tenvo — Dashboard Overhaul" (page 04 Components). Wrap a screen in <TvRoot> to use them. */
import { useId, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { ArrowLeft, ChevronRight, Upload, Minus, Plus, Search, Video, HelpCircle, Bell } from "lucide-react";
import "./tokens.css";
import "./ui2.css";

const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

/** Scope root. Everything inside uses v2 tokens. Leave `dark` unset to follow the admin's dark class; true or false forces a mode. */
export function TvRoot({ children, className, dark }: { children: ReactNode; className?: string; dark?: boolean }) {
  return <div className={cx("tv", dark === true && "tv-dark", dark === false && "tv-light", className)}>{children}</div>;
}

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";
/** Small (32) for desktop toolbars; Medium (44) and Large (52) for phones. One primary per view. */
export function Button({ variant = "secondary", size = "md", block, icon, children, className, type = "button", ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize; block?: boolean; icon?: ReactNode }) {
  return <button type={type} className={cx("tv-btn", `tv-btn--${variant}`, `tv-btn--${size}`, block && "tv-btn--block", className)} {...rest}>{icon}{children}</button>;
}

export type BadgeTone = "neutral" | "success" | "warning" | "danger" | "info" | "brand";
/** Status label: always a word, never colour alone. */
export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={cx("tv-badge", `tv-badge--${tone}`)}>{children}</span>;
}

/** Filter chip with an optional count. Use touch for phone layouts (44 px). */
export function Chip({ selected = false, count, touch, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { selected?: boolean; count?: number; touch?: boolean }) {
  return <button type="button" aria-pressed={selected} className={cx("tv-chip", touch && "tv-chip--touch")} {...rest}>{children}{count !== undefined && <span className="tv-chip__count">{count}</span>}</button>;
}

export type TempTier = "ice" | "cold" | "cool" | "warm";
/** Same tiers as the customer app: 32° and below, 35° and below, 39° and below, warmer. Values in °F. */
export const tempTier = (f: number): TempTier => (f <= 32 ? "ice" : f <= 35 ? "cold" : f <= 39 ? "cool" : "warm");
export const tempWord = (f: number) => ({ ice: "Ice cold", cold: "Properly cold", cool: "Cool, not cold", warm: "Warm" })[tempTier(f)];
export function TempPill({ value, size = "md" }: { value: number | null | undefined; size?: "sm" | "md" }) {
  if (value === null || value === undefined) return <span className={cx("tv-temp", `tv-temp--${size}`)} style={{ background: "var(--tv-subtle)", color: "var(--tv-text-3)" }} aria-label="No reading">—</span>;
  return <span className={cx("tv-temp", `tv-temp--${size}`, `tv-temp--${tempTier(value)}`)} aria-label={`${value} degrees, ${tempWord(value)}`}>{value}°</span>;
}

type FieldBase = { label: string; help?: string; error?: string };
/** Label above, 48 px box, helper or error below. An error replaces the helper with how to fix it. */
export function Field({ label, help, error, id, ...rest }: FieldBase & InputHTMLAttributes<HTMLInputElement>) {
  const auto = useId(); const fieldId = id ?? auto; const hintId = `${fieldId}-hint`;
  return <div className={cx("tv-field", error && "tv-field--error")}>
    <label className="tv-field__label" htmlFor={fieldId}>{label}</label>
    <input id={fieldId} className="tv-field__control" aria-invalid={!!error} aria-describedby={help || error ? hintId : undefined} {...rest} />
    {(error || help) && <span id={hintId} className="tv-field__help">{error || help}</span>}
  </div>;
}
export function TextArea({ label, help, error, id, ...rest }: FieldBase & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const auto = useId(); const fieldId = id ?? auto; const hintId = `${fieldId}-hint`;
  return <div className={cx("tv-field", error && "tv-field--error")}>
    <label className="tv-field__label" htmlFor={fieldId}>{label}</label>
    <textarea id={fieldId} className="tv-field__control" aria-invalid={!!error} aria-describedby={help || error ? hintId : undefined} {...rest} />
    {(error || help) && <span id={hintId} className="tv-field__help">{error || help}</span>}
  </div>;
}

/** Phone list row: reading first, then name, place and how fresh the reading is. The whole row is the tap target. */
export function BarRow({ name, detail, when, temperature, onClick, badge }: { name: string; detail?: string; when?: string; temperature: number | null; onClick?: () => void; badge?: ReactNode }) {
  return <button type="button" className="tv-barrow" onClick={onClick}>
    <TempPill value={temperature} />
    <span className="tv-barrow__text"><span className="tv-barrow__name">{name}{badge && <> {badge}</>}</span>{detail && <span className="tv-barrow__detail">{detail}</span>}</span>
    {when && <span className="tv-barrow__when">{when}</span>}
    <ChevronRight size={20} className="tv-chevron" aria-hidden />
  </button>;
}

/** Bordered container for lists and panels. Never nest cards. */
export function Card({ title, action, children, className }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={cx("tv-card", className)}>{(title || action) && <header className="tv-card__head">{title && <h3>{title}</h3>}{action}</header>}{children}</section>;
}

/** Page title, one-line status, actions on the right; breadcrumb only on detail pages. */
export function PageHeader({ title, status, badge, actions, crumb }: { title: string; status?: ReactNode; badge?: ReactNode; actions?: ReactNode; crumb?: ReactNode }) {
  return <div className="tv-page-header">
    {crumb}
    <div className="tv-page-header__row"><div className="tv-page-header__title"><h1>{title}</h1>{badge}</div>{actions}</div>
    {status && <p>{status}</p>}
  </div>;
}

function Sparkline({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const min = Math.min(...points), max = Math.max(...points), span = max - min || 1;
  const d = points.map((p, i) => `${i === 0 ? "M" : "L"}${((i / (points.length - 1)) * 178 + 1).toFixed(1)} ${(30 - ((p - min) / span) * 26).toFixed(1)}`).join(" ");
  return <svg className="tv-stat__spark" viewBox="0 0 180 32" preserveAspectRatio="none" aria-hidden><path d={d} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" /></svg>;
}
/** One number with a plain label and what changed. Money goes through <Money>, everything else is sans. */
export function StatTile({ label, value, note, trend, direction }: { label: string; value: ReactNode; note?: string; trend?: number[]; direction?: "up" | "down" }) {
  return <div className="tv-stat">
    <span className="tv-body-sm tv-stat__label">{label}</span>
    <span className="tv-num-l">{value}</span>
    {trend && <Sparkline points={trend} />}
    {note && <span className={cx("tv-body-sm", "tv-stat__note", direction && `tv-stat__note--${direction}`)}>{note}</span>}
  </div>;
}

/** Money is the only thing set in mono. */
export function Money({ cents, currency = "USD", large }: { cents: number; currency?: string; large?: boolean }) {
  const text = new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
  return <span className={large ? "tv-money-l" : "tv-money"}>{text}</span>;
}

/** Desktop sidebar item. */
export function NavItem({ icon, label, active, onClick }: { icon: ReactNode; label: string; active?: boolean; onClick?: () => void }) {
  return <button type="button" className="tv-navitem" aria-current={active ? "page" : undefined} onClick={onClick}>{icon}<span>{label}</span></button>;
}
/** Phone bottom tab. Same five destinations as the sidebar. */
export function TabItem({ icon, label, active, onClick }: { icon: ReactNode; label: string; active?: boolean; onClick?: () => void }) {
  return <button type="button" className="tv-tabitem" aria-current={active ? "page" : undefined} onClick={onClick}>{icon}<span>{label}</span></button>;
}
export function TabBar({ children }: { children: ReactNode }) { return <nav className="tv-tabbar" aria-label="Main">{children}</nav>; }

/** Temperature entry: one degree per tap from the bar's last reading. */
export function Stepper({ value, onChange, min = 20, max = 60, unit = "°" }: { value: number; onChange: (v: number) => void; min?: number; max?: number; unit?: string }) {
  return <div className="tv-stepper" role="group" aria-label="Temperature">
    <button type="button" className="tv-stepper__btn" aria-label="One degree colder" onClick={() => onChange(Math.max(min, value - 1))}><Minus size={24} /></button>
    <span className="tv-stepper__value tv-num-xl" aria-live="polite">{value}{unit}</span>
    <button type="button" className="tv-stepper__btn" aria-label="One degree warmer" onClick={() => onChange(Math.min(max, value + 1))}><Plus size={24} /></button>
  </div>;
}

/** Two or three views of the same list. */
export function Segmented<T extends string>({ options, value, onChange, label }: { options: Array<{ value: T; label: string }>; value: T; onChange: (v: T) => void; label: string }) {
  return <div className="tv-seg" role="radiogroup" aria-label={label}>{options.map((o) => <button key={o.value} type="button" className="tv-seg__opt" role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>)}</div>;
}

/** One video per bar: 9:16, shows length or upload progress. */
export function VideoTile({ src, poster, duration, progress, onAdd }: { src?: string; poster?: string; duration?: string; progress?: number; onAdd?: () => void }) {
  if (onAdd) return <button type="button" className="tv-video tv-video--add" onClick={onAdd}><Plus size={20} /><span className="tv-label">Add video</span></button>;
  return <div className="tv-video">
    {src ? <video src={src} poster={poster} muted playsInline preload="metadata" /> : poster ? <img src={poster} alt="" /> : null}
    <span className="tv-video__caption"><Video size={16} aria-hidden />{progress !== undefined && progress < 100 ? `Uploading ${Math.round(progress)}%` : duration}</span>
    {progress !== undefined && progress < 100 && <span className="tv-video__progress"><i style={{ width: `${progress}%` }} /></span>}
  </div>;
}

/** Says what will appear here and gives the one action that fills it. */
export function EmptyState({ icon, title, body, action }: { icon?: ReactNode; title: string; body?: string; action?: ReactNode }) {
  return <div className="tv-empty">{icon}<h3>{title}</h3>{body && <p>{body}</p>}{action}</div>;
}

export type Column<Row> = { key: string; label: string; width?: number | string; numeric?: boolean; primary?: boolean; render: (row: Row) => ReactNode };
/** Desktop table: 52 px rows, hairline dividers, aligned columns. On phones, render BarRow instead. */
export function DataTable<Row>({ columns, rows, rowKey, onRowClick, footer }: { columns: Array<Column<Row>>; rows: Row[]; rowKey: (row: Row) => string; onRowClick?: (row: Row) => void; footer?: ReactNode }) {
  return <>
    <table className="tv-table">
      <thead><tr>{columns.map((c) => <th key={c.key} style={{ width: c.width, textAlign: c.numeric ? "right" : undefined }}>{c.label}</th>)}<th style={{ width: 40 }} aria-hidden /></tr></thead>
      <tbody>{rows.map((r) => <tr key={rowKey(r)} data-clickable={onRowClick ? "" : undefined} onClick={onRowClick ? () => onRowClick(r) : undefined} tabIndex={onRowClick ? 0 : undefined} onKeyDown={onRowClick ? (e) => { if (e.key === "Enter") onRowClick(r); } : undefined}>
        {columns.map((c) => <td key={c.key} className={cx(c.primary && "tv-table__primary", c.numeric && "tv-table__num")}>{c.render(r)}</td>)}
        <td>{onRowClick && <ChevronRight size={16} className="tv-chevron" aria-hidden />}</td>
      </tr>)}</tbody>
    </table>
    {footer && <div className="tv-table-foot">{footer}</div>}
  </>;
}

/** Desktop top bar: search everything, help, notifications, account. */
export function TopBar({ initials, onSearch, placeholder = "Search bars, members and updates" }: { initials: string; onSearch?: () => void; placeholder?: string }) {
  return <header className="tv-topbar">
    <button type="button" className="tv-search" onClick={onSearch}><Search size={16} aria-hidden /><span>{placeholder}</span><kbd className="tv-meta">⌘K</kbd></button>
    <div className="tv-topbar__spacer" />
    <button type="button" className="tv-iconbtn" aria-label="Help"><HelpCircle size={20} /></button>
    <button type="button" className="tv-iconbtn" aria-label="Notifications"><Bell size={20} /></button>
    <span className="tv-avatar" aria-label="Account">{initials}</span>
  </header>;
}

/** The business's own mark (its colour), shown in the workspace switcher only. */
export function BusinessMark({ initials, color }: { initials: string; color?: string }) {
  return <span className="tv-mark" style={color ? { background: color } : undefined}>{initials}</span>;
}

/* Shared page pieces. Both v2 page sets (Today/Bars/Members/Content and the settings, club and money
   pages) use these, so build new ones here instead of per page. */

/** The text to show for a failed request. */
export const errorText = (e: unknown) => (e as { message?: string } | null)?.message || "Something went wrong. Try again.";

/** Inline result of an action: an error says how to fix it; success says what happened. */
export function Message({ tone = "error", children }: { tone?: "error" | "ok"; children: ReactNode }) {
  return <p className={cx("tv-msg", `tv-msg--${tone}`)} role={tone === "error" ? "alert" : "status"}>{children}</p>;
}

/** Back to the list a detail page came from. */
export function BackLink({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" className="tv-back" onClick={onClick}><ArrowLeft size={16} aria-hidden />{label}</button>;
}

/** Placeholder rows while a page loads. */
export function LoadingRows({ label, rows = 3 }: { label: string; rows?: number }) {
  return <div className="tv-skel" role="status" aria-label={label}>{Array.from({ length: rows }, (_, i) => <span key={i} />)}</div>;
}

/** Native select in the Field style: label above, 48 px box, optional helper below. */
export function Select({ label, help, children, className, ...rest }: { label: string; help?: string; children: ReactNode } & SelectHTMLAttributes<HTMLSelectElement>) {
  return <label className="tv-field"><span className="tv-field__label">{label}</span><select className={cx("tv-field__control", "tv-select", className)} {...rest}>{children}</select>{help && <span className="tv-field__help">{help}</span>}</label>;
}

/** What POST /api/admin/media returns. `url` is absolute https and can be saved or sent to apps as-is. */
export type MediaUpload = { url: string; kind: "image" | "video"; contentType: string; bytes: number; width?: number; height?: number; durationSeconds?: number };
const ACCEPT: Record<string, string> = {
  image: "image/jpeg,image/png,image/webp",
  video: "video/mp4,video/quicktime",
  "image,video": "image/jpeg,image/png,image/webp,video/mp4,video/quicktime",
};
/** Pick a photo or video, upload it with progress, and hand back the stored file. Replaces pasted links. */
export function UploadButton({ accept, label, onUploaded, disabled, variant = "secondary" }: {
  accept: "image" | "video" | "image,video"; label: string; onUploaded: (media: MediaUpload) => void; disabled?: boolean; variant?: ButtonVariant;
}) {
  const inputId = useId();
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  function send(file: File) {
    setError(""); setProgress(0);
    const body = new FormData(); body.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/admin/media");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      setProgress(null);
      let data: any = {}; try { data = JSON.parse(xhr.responseText || "{}"); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && data.url) onUploaded(data as MediaUpload);
      else setError(data.message || (xhr.status === 413 ? "That file is too big." : "The upload didn't finish. Try again."));
    };
    xhr.onerror = () => { setProgress(null); setError("The upload didn't finish. Check your connection and try again."); };
    xhr.send(body);
  }
  const busy = progress !== null;
  return <div className="tv-upload">
    <input id={inputId} className="tv-upload__input" type="file" accept={ACCEPT[accept]} disabled={disabled || busy}
      onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (f) send(f); }} />
    <label htmlFor={inputId} className={cx("tv-btn", `tv-btn--${variant}`, "tv-btn--md", (disabled || busy) && "tv-upload--disabled")} aria-disabled={disabled || busy}>
      <Upload size={16} aria-hidden />{busy ? `Uploading ${progress}%` : label}
    </label>
    {busy && <span className="tv-upload__bar" role="progressbar" aria-valuenow={progress ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label="Upload progress"><i style={{ width: `${progress}%` }} /></span>}
    {error && <Message>{error}</Message>}
  </div>;
}
