/* The owner dashboard menu: core pages every business gets, plus the pages each module adds.
   A business's modules come from the platform admin (session.modules, session.coldBeer). Nothing here
   checks a business name. Page keys are stable: they are used in ?panel= links and data-testids. */
import {
  BarChart3, Beer, Camera, CalendarDays, CreditCard, FlaskConical, LayoutDashboard, Link2, MapPin, Megaphone,
  PackageOpen, Palette, Receipt, ScanLine, Settings, ShieldCheck, Star, Terminal, Users,
} from "lucide-react";
import type { Session } from "./api";

export type NavKey =
  | "overview" | "members" | "reports"
  | "push" | "events" | "brand" | "socials"
  | "checkin" | "clubtiers" | "attendance"
  | "redeem" | "plans" | "payments" | "points" | "coldbeer"
  | "locations" | "staff" | "square" | "integrations" | "catalog" | "settings"
  | "rewards-test" | "design" | "pos-test";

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

  { key: "coldbeer", label: "Cold Beer Tracker", icon: Beer, group: "coldbeer", available: (c) => c.coldBeer },

  { key: "checkin", label: "Check-in", icon: ScanLine, group: "club", available: (c) => c.club },
  { key: "clubtiers", label: "Club tiers", icon: CreditCard, group: "club", available: (c) => c.club },
  { key: "attendance", label: "Attendance", icon: BarChart3, group: "club", available: (c) => c.club },

  { key: "redeem", label: "Lookup & redeem", icon: ScanLine, group: "memberships", available: (c) => !c.club },
  { key: "plans", label: "Memberships", icon: CreditCard, group: "memberships", available: (c) => !c.club },
  // Membership invoices belong with whichever membership program the business runs.
  { key: "payments", label: "Payments", icon: Receipt, group: (c) => (c.club ? "club" : "memberships"), minRole: "owner" },

  { key: "points", label: "Points", icon: Star, group: "points", available: (c) => has("points")(c) && !c.club },

  { key: "push", label: "Announcements", icon: Megaphone, group: "content", minRole: "owner" },
  { key: "events", label: "Events", icon: CalendarDays, group: "content", minRole: "owner" },
  { key: "brand", label: "App content", icon: Palette, group: "content" },
  { key: "socials", label: "Socials", icon: Camera, group: "content", minRole: "owner" },

  { key: "locations", label: "Locations", icon: MapPin, group: "setup" },
  { key: "staff", label: "Staff", icon: ShieldCheck, group: "setup" },
  { key: "square", label: "Square connection", icon: Link2, group: "setup", available: has("square"), minRole: "owner" },
  { key: "integrations", label: "POS connection", icon: Settings, group: "setup", available: (c) => has("shift4")(c) && !c.club },
  { key: "catalog", label: "Catalog", icon: PackageOpen, group: "setup", available: has("square") },
  { key: "settings", label: "Business settings", icon: Settings, group: "setup" },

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
    return ITEMS.filter((i) => pages.includes(i.key));
  }
  return ITEMS.filter((item) => {
    if (item.available && !item.available(ctx)) return false;
    if (item.minRole && rank(ctx.role) < rank(item.minRole)) return false;
    if (!platform && ctx.allowedSections && !ctx.allowedSections.includes(item.key)) return false;
    return true;
  });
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
