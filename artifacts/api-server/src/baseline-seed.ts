import { db } from "@workspace/db";
import { locations, plans, tenants } from "@workspace/db/schema";

const baseline = [
  {
    tenant: {
      slug: "a",
      name: "Northstar Club",
      status: "active" as const,
      timezone: "America/Los_Angeles",
      supportEmail: "support@northstar.example",
      brandTokens: {
        brand: { primary: "#B85C38", onPrimary: "#FFFFFF", surface: "#FFFDF8", onSurface: "#2A1B16", background: "#F3E3D3", accent: "#E5A24F" },
      },
      vocabulary: { venue: "clubhouse", venuePlural: "clubhouses", member: "guest", memberPlural: "guests", benefit: "perk", pass: "pass" },
      features: { loyalty: false, events: true, reservations: false },
      homeLayout: "hero_pass",
      tabs: ["home", "locations", "benefits", "profile"],
    },
    locations: [
      { name: "Harbor House", kind: "fixed" as const, address: "101 Harbor Way", lat: 37.8044, lng: -122.2712, sortOrder: 0 },
    ],
    plans: [
      { name: "Standard Membership", description: "Ongoing member access.", priceCents: 2500, billingCadence: "monthly" as const, active: true, sortOrder: 0, benefits: [] },
      { name: "Plus Membership", description: "Expanded member access.", priceCents: 4500, billingCadence: "monthly" as const, active: true, sortOrder: 1, benefits: [] },
    ],
  },
  {
    tenant: {
      slug: "b",
      name: "Cinder Society",
      status: "active" as const,
      timezone: "America/New_York",
      supportEmail: "hello@cinder.example",
      brandTokens: {
        brand: { primary: "#FF2D55", onPrimary: "auto", surface: "#121212", onSurface: "#F8F8F8", background: "#050505", accent: "#00E5A8" },
      },
      vocabulary: { venue: "house", venuePlural: "houses", member: "patron", memberPlural: "patrons", benefit: "privilege", pass: "pass" },
      features: { loyalty: true, events: false, reservations: true, waitlist: true },
      homeLayout: "catalog_first",
      tabs: ["catalog", "pass", "schedule", "account"],
    },
    locations: [
      { name: "Cinder Loft", kind: "fixed" as const, address: "22 Mercer Street", lat: 40.7421, lng: -74.0059, sortOrder: 0 },
    ],
    plans: [
      { name: "Standard Membership", description: "Ongoing member access.", priceCents: 2500, billingCadence: "monthly" as const, active: true, sortOrder: 0, benefits: [] },
      { name: "Plus Membership", description: "Expanded member access.", priceCents: 4500, billingCadence: "monthly" as const, active: true, sortOrder: 1, benefits: [] },
    ],
  },
  {
    tenant: {
      slug: "hammer-burger",
      name: "Hammer Burger",
      status: "active" as const,
      timezone: "America/Los_Angeles",
      supportEmail: "hello@hammerburger.example",
      brandTokens: {
        brand: { background: "#0B0B0B", surface: "#141414", primary: "#E23B2E", onPrimary: "auto", onSurface: "#F4F1EA", accent: "#F2C14E" },
        type: { displayFamily: "Anton", bodyFamily: "Inter", displayCase: "upper", displayTracking: "-0.005em" },
        shape: { radius: 2, cardRadius: 4, buttonStyle: "square" },
        assets: {
          logoMark: "https://placehold.co/160x160/E23B2E/FFFFFF?text=HB",
          logoWord: "https://placehold.co/480x120/E23B2E/FFFFFF?text=Hammer+Burger",
          passArt: "https://placehold.co/1200x630/F2C14E/0B0B0B?text=Hammer+Card",
        },
      },
      vocabulary: { venue: "shop", venuePlural: "shops", catalog: "Menu", catalogItem: "item", member: "member", memberPlural: "members", benefit: "perk", pass: "Hammer Card" },
      features: { catalog: true, events: true, pass: true, locations: true, truckSchedule: true, ordering: false, giftCards: false, referrals: false },
      homeLayout: "hero_pass",
      tabs: ["home", "menu", "pass", "account"],
    },
    locations: [
      { name: "Downtown Santa Ana", kind: "fixed" as const, address: "313 N Bush St, Santa Ana, CA 92701", lat: 33.7455, lng: -117.8677, sortOrder: 0 },
      { name: "The Truck", kind: "mobile" as const, address: "Santa Ana, CA", lat: 33.749, lng: -117.868, sortOrder: 1 },
    ],
    plans: [
      { name: "Standard Membership", description: "Four monthly Hammer Burger perks.", priceCents: 2500, billingCadence: "monthly" as const, active: true, sortOrder: 0, benefits: [
        { key: "smash", label: "Smash burger", type: "countable", quantity: 1, period: "monthly" },
        { key: "fries", label: "Fries", type: "countable", quantity: 1, period: "monthly" },
        { key: "discount", label: "Member discount", type: "standing", value: true },
      ] },
      { name: "Plus Membership", description: "Expanded monthly Hammer Burger perks.", priceCents: 4500, billingCadence: "monthly" as const, active: true, sortOrder: 1, benefits: [
        { key: "smash", label: "Smash burger", type: "countable", quantity: 2, period: "monthly" },
        { key: "fries", label: "Fries", type: "countable", quantity: 2, period: "monthly" },
        { key: "shake", label: "Shake", type: "countable", quantity: 1, period: "monthly" },
        { key: "discount", label: "Member discount", type: "standing", value: true },
      ] },
    ],
  },
];

export async function seedBaseline(): Promise<void> {
  await db.transaction(async (tx) => {
    for (const item of baseline) {
      const tenantValues: typeof tenants.$inferInsert = {
        ...item.tenant,
        brandTokens: item.tenant.brandTokens as typeof tenants.$inferInsert.brandTokens,
        vocabulary: item.tenant.vocabulary as typeof tenants.$inferInsert.vocabulary,
        features: item.tenant.features as typeof tenants.$inferInsert.features,
        draftTokens: {},
        configVersion: 1,
        posProvider: "manual",
        posConfig: {},
      };
      const [tenant] = await tx
        .insert(tenants)
        .values(tenantValues)
        .onConflictDoNothing({ target: tenants.slug })
        .returning({ id: tenants.id });

      const existing = tenant ?? await tx.query.tenants.findFirst({
        columns: { id: true },
        where: (table, { eq }) => eq(table.slug, item.tenant.slug),
      });
      if (!existing) throw new Error(`Unable to resolve baseline tenant ${item.tenant.slug}`);

      for (const location of item.locations) {
        await tx.insert(locations).values({
          ...location,
          tenantId: existing.id,
          timezone: item.tenant.timezone,
          active: true,
        }).onConflictDoNothing({
          target: [locations.tenantId, locations.name],
        });
      }

      for (const plan of item.plans) {
        await tx.insert(plans).values({
          ...plan,
          tenantId: existing.id,
        }).onConflictDoNothing({
          target: [plans.tenantId, plans.name],
        });
      }
    }
  });
}