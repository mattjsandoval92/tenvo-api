/* The owner dashboard menu: core pages every business gets, plus the pages each module adds.
   A business's modules come from the platform admin (session.modules, session.coldBeer). Nothing here
   checks a business name. Page keys are stable: they are used in ?panel= links and data-testids. */
import {
  Activity, BarChart3, Beer, Camera, CalendarDays, CreditCard, FlaskConical, LayoutDashboard, Link2, MapPin, Megaphone,
  Gift, PackageOpen, Palette, ShoppingBag, Receipt, ScanLine, Settings, ShieldCheck, Star, Terminal, Users,
} from "lucide-react";
import type { Session } from "./api";

export type NavKey =
  | "overview" | "members" | "reports"
  | "push" | "events" | "brand" | "socials" | "shop"
  | "checkin" | "clubtiers" | "attendance"
  | "redeem" | "plans" | "payments" | "points" | "rewards" | "coldbeer"
  | "locations" | "staff" | "square" | "integrations" | "pos" | "catalog" | "settings"
  | "rewards-test" | "design" | "pos-test" | "insights";

export type NavGroupKey = "core" | "content" | "club" | "memberships" | "points" | "coldbeer" | "setup" | "platform";
export const NAV_GROUPS: Array<{ key: NavGroupKey; label: string }> = [
  { key: "core", label: "Everyone" },
  { key: "coldbeer", label: "Cold Beer" },
  { key: "club", label: "Club memberships" },
  { key: "memberships", label: "Memberships" },
  { key: "points", label: "Loyalty points" },
  { key: "content", label: "Content" },
  { key: "setup", label: "Settings" },
  { key: "platform", label: "Tenvo only" },
];

type Role = string;
export type NavContext = {
  role: Role;
  /** Club operating mode. Until the mode moves to the platform client page, club and loyalty pages follow it. */
  club: boolean;
  modules: string[];
  coldBeer: boolean;
  /** Optional per-business allow-list of pages. Platform administrators always see everything. */
  allowedSections: string[] | null;
  dev?: boolean;
};

type Item = {
  key: NavKey;
  label: string;
  icon: any;
  group: NavGroupKey | ((ctx: NavContext) => NavGroupKey);
  /** Whether the business has this page at all. */
  available?: (ctx: NavContext) => boolean;
  /** Lowest role that sees it. Staff only ever see their service page (see staffPage). */
  minRole?: "manager" | "owner" | "platform_admin";
};

const has = (m: string) => (ctx: NavContext) => ctx.modules.includes(m);
const ITEMS: Item[] = [
  { key: "overview", label: "Overview", icon: LayoutDashboard, group: "core" },
  { key: "members", label: "Members", icon: Users, group: "core" },
  { key: "reports", label: "Reports", icon: BarChart3, group: "core" },
  // Shopify store numbers. Offered to Cold Beer businesses and any business with the shopify module.
  { key: "shop", label: "Shop", icon: ShoppingBag, group: "core", minRole: "owner", available: (c) => c.coldBeer || has("shopify")(c) },

  { key: "coldbeer", label: "Cold Beer Tracker", icon: Beer, group: "coldbeer", available: (c) => c.coldBeer },

  { key: "checkin", label: "Check-in", icon: ScanLine, group: "club", available: (c) => c.club },
  { key: "clubtiers", label: "Club tiers", icon: CreditCard, group: "club", available: (c) => c.club },
  { key: "attendance", label: "Attendance", icon: BarChart3, group: "club", available: (c) => c.club },

  { key: "redeem", label: "Lookup & redeem", icon: ScanLine, group: "memberships", available: (c) => !c.club },
  { key: "plans", label: "Memberships", icon: CreditCard, group: "memberships", available: (c) => !c.club },
  // Membership invoices belong with whichever membership program the business runs.
  { key: "payments", label: "Payments", icon: Receipt, group: (c) => (c.club ? "club" : "memberships"), minRole: "owner" },

  { key: "points", label: "Points", icon: Star, group: "points", available: (c) => has("points")(c) && !c.club },
  // What points buy, and the QR guests scan to join.
  { key: "rewards", label: "Rewards & join", icon: Gift, group: "points", minRole: "manager", available: (c) => has("points")(c) && !c.club },

  { key: "push", label: "Announcements", icon: Megaphone, group: "content", minRole: "owner" },
  { key: "events", label: "Events", icon: CalendarDays, group: "content", minRole: "owner" },
  // App design is set by Tenvo, not the owner (the server enforces it too).
  { key: "brand", label: "App content", icon: Palette, group: "content", minRole: "platform_admin" },
  { key: "socials", label: "Socials", icon: Camera, group: "content", minRole: "owner" },

  { key: "locations", label: "Locations", icon: MapPin, group: "setup" },
  { key: "staff", label: "Staff", icon: ShieldCheck, group: "setup" },
  { key: "square", label: "Square connection", icon: Link2, group: "setup", available: has("square"), minRole: "owner" },
  { key: "integrations", label: "POS connection", icon: Settings, group: "setup", available: (c) => has("shift4")(c) && !c.club },
  // Which point of sale the business uses and how its purchases reach points (Clover connects here).
  { key: "pos", label: "Point of sale", icon: Receipt, group: "setup", minRole: "owner", available: (c) => has("points")(c) && !c.club },
  { key: "catalog", label: "Catalog", icon: PackageOpen, group: "setup", available: has("square") },
  { key: "settings", label: "Business settings", icon: Settings, group: "setup" },

  { key: "insights", label: "Insights", icon: Activity, group: "platform", minRole: "platform_admin" },
  { key: "rewards-test", label: "Rewards test (Sandbox)", icon: FlaskConical, group: "platform", minRole: "platform_admin" },
  { key: "design", label: "Design system v2", icon: Palette, group: "platform", minRole: "platform_admin" },
  { key: "pos-test", label: "POS test console", icon: Terminal, group: "platform", minRole: "platform_admin", available: (c) => !!c.dev },
];

const RANK: Record<string, number> = { staff: 0, manager: 1, owner: 2, platform_admin: 3 };
const rank = (role: string) => RANK[role] ?? 0;

/** Every page the dashboard knows, for labels and lookups. */
export const ALL_NAV = ITEMS;
export const navItem = (key: NavKey) => ITEMS.find((i) => i.key === key)!;
export const isNavKey = (value: unknown): value is NavKey => ITEMS.some((i) => i.key === value);

/** The one page front-of-house staff get. */
export function staffPage(ctx: NavContext): NavKey {
  if (ctx.coldBeer) return "coldbeer";
  if (ctx.club) return "checkin";
  return ctx.modules.includes("points") ? "points" : "redeem";
}

/** The pages this person sees for this business, in menu order. */
export function buildNav(ctx: NavContext): Item[] {
  const platform = ctx.role === "platform_admin";
  if (rank(ctx.role) === 0) {
    const page = staffPage(ctx);
    // Staff at a points business can also look up memberships.
    const pages: NavKey[] = page === "points" ? ["redeem", "points"] : [page];
    return pointsFirst(ITEMS.filter((i) => pages.includes(i.key)), ctx);
  }
  return pointsFirst(ITEMS.filter((item) => {
    if (item.available && !item.available(ctx)) return false;
    if (item.minRole && rank(ctx.role) < rank(item.minRole)) return false;
    if (!platform && ctx.allowedSections && !ctx.allowedSections.includes(item.key)) return false;
    return true;
  }), ctx);
}

/** A points business works from Points, so its points pages come before the membership lookup. */
function pointsFirst(items: Item[], ctx: NavContext): Item[] {
  if (ctx.club || !ctx.modules.includes("points")) return items;
  const first: NavKey[] = ["points", "rewards"];
  return [...items.filter((i) => first.includes(i.key)), ...items.filter((i) => !first.includes(i.key))];
}

/** The visible pages grouped under their headings, empty groups left out. */
export function groupNav(items: Item[], ctx: NavContext) {
  const groupOf = (i: Item) => (typeof i.group === "function" ? i.group(ctx) : i.group);
  return NAV_GROUPS.map((g) => ({ ...g, items: items.filter((i) => groupOf(i) === g.key) })).filter((g) => g.items.length);
}

export function navContext(session: Session, dev = false): NavContext {
  return {
    role: session.staff.role,
    club: session.operatingMode === "club",
    modules: session.modules ?? [],
    coldBeer: !!session.coldBeer?.length,
    allowedSections: session.staff.role === "platform_admin" ? null : session.adminSections ?? null,
    dev,
  };
}

/* Service UI v2: five places instead of a long menu (Figma "Tenvo — Dashboard Overhaul", Structure).
   Today, the business's own module (Bars for Cold Beer), Members, Content and Settings. Pages that
   share a place become tabs at the top of it. Keys stay the same, so ?panel= links keep working. */
export type PlaceKey = "today" | "module" | "members" | "content" | "settings" | "tenvo";
export type Place = { key: PlaceKey; label: string; icon: any; pages: Item[] };

const PAGE_PLACE: Partial<Record<NavKey, PlaceKey>> = {
  overview: "today", reports: "today", shop: "today",
  members: "members",
  push: "content", events: "content", brand: "content", socials: "content",
  locations: "settings", staff: "settings", square: "settings", integrations: "settings", pos: "settings", catalog: "settings", settings: "settings",
  insights: "tenvo", "rewards-test": "tenvo", design: "tenvo", "pos-test": "tenvo",
};
/** Short tab labels inside a place. */
export const TAB_LABEL: Partial<Record<NavKey, string>> = {
  push: "Updates", overview: "Summary", shop: "Shop", reports: "Reports", coldbeer: "Bars", brand: "App content", settings: "Business",
  square: "Square", integrations: "POS", pos: "Point of sale", insights: "Insights", "rewards-test": "Rewards test", design: "Design system", "pos-test": "POS test",
};

/** The module place takes its name from what the business runs. */
function moduleLabel(ctx: NavContext): { label: string; icon: any } {
  if (ctx.coldBeer) return { label: "Bars", icon: Beer };
  if (ctx.club) return { label: "Club", icon: CreditCard };
  if (ctx.modules.includes("points")) return { label: "Loyalty", icon: Star };
  return { label: "Memberships", icon: CreditCard };
}

export function buildPlaces(items: Item[], ctx: NavContext): Place[] {
  const mod = moduleLabel(ctx);
  const defs: Array<Omit<Place, "pages">> = [
    { key: "today", label: "Today", icon: LayoutDashboard },
    { key: "module", label: mod.label, icon: mod.icon },
    { key: "members", label: "Members", icon: Users },
    { key: "content", label: "Content", icon: Megaphone },
    { key: "settings", label: "Settings", icon: Settings },
    { key: "tenvo", label: "Tenvo", icon: FlaskConical },
  ];
  return defs
    .map((d) => ({ ...d, pages: items.filter((i) => (PAGE_PLACE[i.key] ?? "module") === d.key) }))
    .filter((p) => p.pages.length);
}
export const placeOfPage = (places: Place[], key: NavKey) => places.find((p) => p.pages.some((i) => i.key === key));
