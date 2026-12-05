/**
 * Per-business modules.
 *
 * Every business gets the core product (Today, Members, Content, Settings, the member app).
 * Everything else is a module a platform administrator switches on for that business, stored in
 * `tenants.features.modules`. Code checks modules, never a business name or slug.
 *
 * A club module can name a `preset`: a content pack (tier templates, sample events, card finishes,
 * approved Stripe products, a locked brand palette). Presets are content, not permissions: a business
 * without a preset still gets checkout, owner billing and the benefits configured on its module.
 */

export const MODULE_KEYS = ["club", "points", "square", "shift4", "shopify"] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

/** The Hammer Burger content pack. A preset name, not a tenant check. */
export const HAMMER_PRESET = "hammer";
export const CLUB_PRESETS = [HAMMER_PRESET] as const;

export type ClubBenefit = {
  key: string;
  title: string;
  description: string;
  /** monthly: one use per calendar month for members on a listed plan. birthday: one use in the birthday month for members who opted in. */
  kind: "monthly" | "birthday";
  /** Plan names (or whole words in them) that include a monthly benefit. */
  plans?: string[];
};

export type ClubModule = {
  enabled: boolean;
  preset: string | null;
  /** Allows TapPass Stripe sandbox checkout and cancellation for this business. */
  sandboxCheckout: boolean;
  benefits: ClubBenefit[];
};

export type TenantModules = {
  club: ClubModule;
  points: { enabled: boolean };
  square: { enabled: boolean };
  shift4: { enabled: boolean };
  /** Shop tab: Shopify store numbers read live through the owner's OAuth connection. */
  shopify: { enabled: boolean };
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

function parseBenefit(value: unknown): ClubBenefit | null {
  const b = record(value);
  const key = text(b.key, 60);
  const title = text(b.title, 120);
  if (!key || !/^[a-z0-9_]+$/.test(key) || !title) return null;
  const kind = b.kind === "birthday" ? "birthday" : b.kind === "monthly" ? "monthly" : null;
  if (!kind) return null;
  const plans = Array.isArray(b.plans)
    ? b.plans.map((p) => text(p, 80)).filter((p): p is string => !!p).slice(0, 20)
    : [];
  return { key, title, description: text(b.description, 400) ?? "", kind, ...(kind === "monthly" ? { plans } : {}) };
}

/** Reads `features.modules` (or the modules object itself) into a complete, safe shape. */
export function parseModules(raw: unknown): TenantModules {
  const m = record(raw);
  const club = record(m.club);
  const benefits = Array.isArray(club.benefits)
    ? club.benefits.map(parseBenefit).filter((b): b is ClubBenefit => !!b).slice(0, 20)
    : [];
  const preset = text(club.preset, 40);
  return {
    club: {
      enabled: club.enabled === true,
      preset: preset && (CLUB_PRESETS as readonly string[]).includes(preset) ? preset : null,
      sandboxCheckout: club.sandboxCheckout === true,
      benefits: [...new Map(benefits.map((b) => [b.key, b])).values()],
    },
    points: { enabled: record(m.points).enabled === true },
    square: { enabled: record(m.square).enabled === true },
    shift4: { enabled: record(m.shift4).enabled === true },
    shopify: { enabled: record(m.shopify).enabled === true },
  };
}

/** The club module only counts while it is switched on; a disabled club keeps no preset or flags. */
export function activeClub(modules: TenantModules): ClubModule {
  return modules.club.enabled ? modules.club : { enabled: false, preset: null, sandboxCheckout: false, benefits: [] };
}

/** What Hammer Burger had before modules existed. Written once by the legacy backfill and by seeds. */
export const LEGACY_HAMMER_MODULES = {
  club: {
    enabled: true,
    preset: HAMMER_PRESET,
    sandboxCheckout: true,
    benefits: [
      {
        key: "burger_of_month",
        title: "Burger of the month",
        description: "One monthly special, in store. Show staff before redeeming.",
        kind: "monthly",
        plans: ["Burger Club", "Hammer Head", "VIP"],
      },
      {
        key: "birthday_dessert",
        title: "Your birthday dessert",
        description:
          "One free ice cream, float or milkshake during your birthday month. Free members included. In store only; expires at month end.",
        kind: "birthday",
      },
    ],
  },
  points: { enabled: true },
  square: { enabled: true },
  shift4: { enabled: false },
  shopify: { enabled: false },
} satisfies Record<ModuleKey, unknown>;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** True when a plan name contains one of the configured plan names as whole words, ignoring case. */
export function planMatches(planName: string, plans: string[] = []) {
  return plans.some((p) => new RegExp(`(^|\\b)${escape(p)}(\\b|$)`, "i").test(planName));
}

/** The club content pack named in a tenant's `features`, or null. */
export function presetOf(features: unknown): string | null {
  return activeClub(parseModules(record(features).modules)).preset;
}

/** Keys of the modules switched on in a tenant's `features`, for the dashboard menu. */
export function enabledModules(features: unknown): ModuleKey[] {
  const modules = parseModules(record(features).modules);
  return MODULE_KEYS.filter((key) => modules[key].enabled);
}
