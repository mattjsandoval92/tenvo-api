/* Tenvo Service UI v2 shell: sidebar of five places on desktop, a bottom tab bar on phones, a quiet
   top bar, and tabs when a place holds more than one page. Pages inside are unchanged for now; they
   move to v2 components place by place (steps 3–5). */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { LogOut, Moon, MoreHorizontal, ScanLine, ShieldCheck, Sun } from "lucide-react";
import type { NavKey, Place } from "../navigation";
import { TAB_LABEL } from "../navigation";
import { BusinessMark, TvRoot } from "./index";
import "./shell.css";

const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "T";

export type ShellProps = {
  places: Place[];
  active: NavKey | null;          // null while the platform's All clients view is open
  onGo: (key: NavKey) => void;
  businessName: string;
  staffName: string;
  roleLabel: string;
  dark: boolean;
  onToggleDark: () => void;
  onSignOut: () => void;
  staffAppHref?: string;
  allClients?: { active: boolean; onOpen: () => void };
  banner?: ReactNode;
  title: string;
  description?: string;
  children: ReactNode;
};

function AccountMenu({ p, onClose }: { p: ShellProps; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [onClose]);
  return <div className="tv-menu" role="menu" ref={ref}>
    <div className="tv-menu__who"><strong className="tv-label">{p.staffName}</strong><span className="tv-meta tv-muted">{p.roleLabel}</span></div>
    <button type="button" role="menuitem" onClick={() => { p.onToggleDark(); onClose(); }}>{p.dark ? <Sun size={16} /> : <Moon size={16} />}{p.dark ? "Light appearance" : "Dark appearance"}</button>
    {p.staffAppHref && <a role="menuitem" href={p.staffAppHref}><ScanLine size={16} />Staff check-in app</a>}
    <button type="button" role="menuitem" onClick={p.onSignOut}><LogOut size={16} />Sign out</button>
  </div>;
}

export function Shell(p: ShellProps) {
  const [menu, setMenu] = useState(false);
  const [more, setMore] = useState(false);
  const current = p.active ? p.places.find((pl) => pl.pages.some((i) => i.key === p.active)) : undefined;
  const openPlace = (pl: Place) => { setMore(false); if (!pl.pages.some((i) => i.key === p.active)) p.onGo(pl.pages[0].key); };
  // Phones show four places plus More when there are more than five destinations.
  const destinations = p.places.length + (p.allClients ? 1 : 0);
  const tabs = destinations > 5 ? p.places.slice(0, 4) : p.places;
  const overflow = destinations > 5 ? p.places.slice(4) : [];
  const mark = p.allClients?.active ? "T" : initialsOf(p.businessName);

  return <TvRoot dark={p.dark} className="tv-shell">
    <a className="tv-skip" href="#tv-main">Skip to content</a>
    <aside className="tv-shell__side" aria-label="Workspace">
      <div className="tv-shell__brand"><BusinessMark initials={mark} /><div><strong className="tv-label">{p.allClients?.active ? "Tenvo platform" : p.businessName}</strong><span className="tv-meta tv-faint">{p.allClients?.active ? "All client workspaces" : "Workspace"}</span></div></div>
      <nav className="tv-shell__nav">
        {p.allClients && <button type="button" className="tv-navitem" aria-current={p.allClients.active ? "page" : undefined} onClick={p.allClients.onOpen} data-testid="nav-all-clients"><ShieldCheck size={18} aria-hidden /><span>All clients</span></button>}
        {p.places.map((pl) => { const Icon = pl.icon; return <button key={pl.key} type="button" className="tv-navitem" aria-current={!p.allClients?.active && current?.key === pl.key ? "page" : undefined} onClick={() => openPlace(pl)} data-testid={`place-${pl.key}`}><Icon size={18} aria-hidden /><span>{pl.label}</span></button>; })}
      </nav>
      <div className="tv-shell__foot">
        {p.staffAppHref && <a className="tv-navitem" href={p.staffAppHref}><ScanLine size={18} aria-hidden /><span>Staff check-in app</span></a>}
        <button type="button" className="tv-navitem" onClick={p.onToggleDark} aria-pressed={p.dark}>{p.dark ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}<span>{p.dark ? "Light appearance" : "Dark appearance"}</span></button>
        <div className="tv-shell__me"><span className="tv-avatar" aria-hidden>{initialsOf(p.staffName)}</span><div><strong className="tv-label">{p.staffName}</strong><span className="tv-meta tv-faint">{p.roleLabel}</span></div><button type="button" className="tv-iconbtn" aria-label="Sign out" onClick={p.onSignOut}><LogOut size={18} /></button></div>
      </div>
    </aside>

    <div className="tv-shell__body">
      <header className="tv-shell__top">
        <div className="tv-shell__topbrand"><BusinessMark initials={mark} /><strong className="tv-label">{p.allClients?.active ? "Tenvo platform" : p.businessName}</strong></div>
        <div className="tv-topbar__spacer" />
        <div className="tv-shell__account">
          <button type="button" className="tv-avatar tv-avatar--btn" aria-label="Account" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>{initialsOf(p.staffName)}</button>
          {menu && <AccountMenu p={p} onClose={() => setMenu(false)} />}
        </div>
      </header>

      <main id="tv-main" tabIndex={-1} className="tv-shell__main">
        {p.banner}
        <div className="tv-shell__head">
          <h1 className="tv-title">{p.title}</h1>
          {p.description && <p className="tv-body-sm tv-muted">{p.description}</p>}
        </div>
        {current && current.pages.length > 1 && !p.allClients?.active && <div className="tv-shell__tabs" role="tablist" aria-label={current.label}>
          {current.pages.map((i) => <button key={i.key} type="button" role="tab" aria-selected={p.active === i.key} onClick={() => p.onGo(i.key)} data-testid={`nav-${i.key}`}>{TAB_LABEL[i.key] ?? i.label}</button>)}
        </div>}
        <div className="tv-shell__page">{p.children}</div>
      </main>
    </div>

    <nav className="tv-tabbar tv-shell__tabbar" aria-label="Main">
      {p.allClients && destinations <= 5 && <button type="button" className="tv-tabitem" aria-current={p.allClients.active ? "page" : undefined} onClick={p.allClients.onOpen}><ShieldCheck size={22} aria-hidden /><span>Clients</span></button>}
      {tabs.map((pl) => { const Icon = pl.icon; return <button key={pl.key} type="button" className="tv-tabitem" aria-current={!p.allClients?.active && current?.key === pl.key ? "page" : undefined} onClick={() => openPlace(pl)}><Icon size={22} aria-hidden /><span>{pl.label}</span></button>; })}
      {destinations > 5 && <button type="button" className="tv-tabitem" aria-haspopup="menu" aria-expanded={more} aria-current={(overflow.some((pl) => pl.key === current?.key) || p.allClients?.active) ? "page" : undefined} onClick={() => setMore((m) => !m)}><MoreHorizontal size={22} aria-hidden /><span>More</span></button>}
    </nav>
    {more && <div className="tv-sheet-backdrop" aria-hidden onClick={() => setMore(false)} />}
    {more && <div className="tv-sheet" role="menu" aria-label="More places">
      {p.allClients && <button type="button" role="menuitem" onClick={() => { setMore(false); p.allClients!.onOpen(); }}><ShieldCheck size={20} />All clients</button>}
      {overflow.map((pl) => { const Icon = pl.icon; return <button key={pl.key} type="button" role="menuitem" onClick={() => openPlace(pl)}><Icon size={20} />{pl.label}</button>; })}
      <button type="button" role="menuitem" className="tv-sheet__close" onClick={() => setMore(false)}>Close</button>
    </div>}
  </TvRoot>;
}
