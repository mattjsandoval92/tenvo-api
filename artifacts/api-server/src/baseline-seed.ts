import { db } from "@workspace/db";
import { randomInt } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  entitlements,
  locations,
  members,
  memberships,
  passes,
  plans,
  staffUsers,
  tenants,
} from "@workspace/db/schema";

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
        brand: { background: "#000000", surface: "#252524", primary: "#F1D123", onPrimary: "#000000", onSurface: "#FFFFFF", accent: "#409546" },
        type: { displayFamily: "Anton", bodyFamily: "Inter", displayCase: "upper", displayTracking: "-0.005em" },
        shape: { radius: 2, cardRadius: 4, buttonStyle: "square" },
        assets: {
          logoMark: "https://placehold.co/160x160/F1D123/000000?text=HB",
          logoWord: "https://placehold.co/480x120/F1D123/000000?text=Hammer+Burger",
          passArt: "https://placehold.co/1200x630/409546/FFFFFF?text=Hammer+Card",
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
      { id: "10000000-0000-4000-8000-000000000501", name: "Mug Club", description: "Free monthly Hammer Burger membership.", priceCents: 0, billingCadence: "monthly" as const, active: true, sortOrder: 0, benefits: [
        { key: "pour", label: "Larger pour", kind: "standing", type: "flag" },
        { key: "member_discount", label: "10% off", kind: "standing", type: "percent_discount", value: 10 },
      ] },
      { id: "10000000-0000-4000-8000-000000000502", name: "VIP", description: "Monthly VIP perks and access.", priceCents: 1500, billingCadence: "monthly" as const, active: true, sortOrder: 1, benefits: [
        { key: "pour", label: "Larger pour", kind: "standing", type: "flag" },
        { key: "special", label: "Monthly special burger", kind: "countable", type: "countable", quantity: 1, period: "month" },
        { key: "merch", label: "Exclusive merch access", kind: "standing", type: "flag" },
        { key: "member_discount", label: "15% off", kind: "standing", type: "percent_discount", value: 15 },
      ] },
      { id: "10000000-0000-4000-8000-000000000503", name: "VIP Annual", description: "Annual VIP perks, access, and anniversary benefit.", priceCents: 15000, billingCadence: "annual" as const, active: true, sortOrder: 2, benefits: [
        { key: "pour", label: "Larger pour", kind: "standing", type: "flag" },
        { key: "special", label: "Monthly special burger", kind: "countable", type: "countable", quantity: 1, period: "month" },
        { key: "merch", label: "Exclusive merch access", kind: "standing", type: "flag" },
        { key: "member_discount", label: "15% off", kind: "standing", type: "percent_discount", value: 15 },
        { key: "anniversary", label: "Free item on your anniversary", kind: "countable", type: "countable", quantity: 1, period: "year" },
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

      let planConfigChanged = false;
      for (const plan of item.plans) {
        const inserted = await tx.insert(plans).values({
          ...plan,
          tenantId: existing.id,
        }).onConflictDoNothing({
          target: [plans.tenantId, plans.name],
        }).returning({ id: plans.id });
        planConfigChanged ||= inserted.length > 0;
      }

      if (item.tenant.slug === "hammer-burger") {
        const deactivated = await tx.update(plans).set({ active: false }).where(and(
          eq(plans.tenantId, existing.id),
          eq(plans.active, true),
          inArray(plans.name, ["Standard Membership", "Plus Membership"]),
        )).returning({ id: plans.id });
        planConfigChanged ||= deactivated.length > 0;
        if (planConfigChanged) {
          await tx.update(tenants).set({
            configVersion: sql`${tenants.configVersion} + 1`,
            updatedAt: new Date(),
          }).where(eq(tenants.id, existing.id));
        }
      }
    }

    const hammer = await tx.query.tenants.findFirst({
      columns: { id: true },
      where: (table, { eq }) => eq(table.slug, "hammer-burger"),
    });
    if (!hammer) throw new Error("Unable to resolve Hammer Burger tenant");

    await tx.insert(staffUsers).values({
      id: "10000000-0000-4000-8000-000000000301",
      tenantId: hammer.id,
      email: "owner@hammerburger.example",
      name: "Hammer Demo Owner",
      role: "owner",
      permissions: {},
      passwordHash: null,
      pinHash: null,
      active: true,
    }).onConflictDoNothing({ target: staffUsers.email });

    const [demoMember] = await tx.insert(members).values({
      id: "10000000-0000-4000-8000-000000000401",
      tenantId: hammer.id,
      name: "Hammer VIP Demo Member",
      email: "vip-member@hammerburger.example",
      memberSince: new Date(),
      status: "active",
    }).onConflictDoNothing({
      target: [members.tenantId, members.email],
    }).returning({ id: members.id });
    const member = demoMember ?? await tx.query.members.findFirst({
      columns: { id: true },
      where: (table, { and, eq }) => and(
        eq(table.tenantId, hammer.id),
        eq(table.email, "vip-member@hammerburger.example"),
      ),
    });
    const vip = await tx.query.plans.findFirst({
      columns: { id: true },
      where: (table, { and, eq }) => and(
        eq(table.tenantId, hammer.id),
        eq(table.name, "VIP"),
      ),
    });
    if (!member || !vip) throw new Error("Unable to resolve Hammer demo member or VIP plan");

    const periodStart = new Date();
    const periodEnd = new Date(periodStart);
    periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);
    await tx.insert(memberships).values({
      id: "10000000-0000-4000-8000-000000000701",
      tenantId: hammer.id,
      memberId: member.id,
      planId: vip.id,
      status: "active",
      paymentSource: "comp",
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      nextBillingDate: null,
      consecutivePeriods: 1,
    }).onConflictDoNothing({ target: memberships.id });

    const demoMembership = await tx.query.memberships.findFirst({
      columns: { id: true, currentPeriodStart: true, currentPeriodEnd: true },
      where: (table, { eq }) => eq(table.id, "10000000-0000-4000-8000-000000000701"),
    });
    if (!demoMembership) throw new Error("Unable to resolve Hammer demo membership");
    await tx.insert(entitlements).values({
      id: "10000000-0000-4000-8000-000000000801",
      tenantId: hammer.id,
      membershipId: demoMembership.id,
      periodStart: demoMembership.currentPeriodStart,
      periodEnd: demoMembership.currentPeriodEnd,
      balances: { special: { remaining: 1 } },
      version: 0,
    }).onConflictDoNothing({
      target: [
        entitlements.tenantId,
        entitlements.membershipId,
        entitlements.periodStart,
        entitlements.periodEnd,
      ],
    });

    await tx.insert(passes).values({
      id: "10000000-0000-4000-8000-000000000901",
      tenantId: hammer.id,
      memberId: member.id,
      publicId: "PASS-HAMMER-VIP-DEMO",
      pin: String(randomInt(100000, 1000000)),
    }).onConflictDoNothing({ target: passes.id });
  });
}