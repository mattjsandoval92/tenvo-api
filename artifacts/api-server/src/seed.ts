import { db, pool } from "@workspace/db";
import {
  entitlements,
  locationSchedule,
  locations,
  members,
  memberships,
  passes,
  plans,
  tenants,
} from "@workspace/db/schema";

const seedTenants = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    slug: "a",
    name: "Northstar Club",
    status: "active" as const,
    timezone: "America/Los_Angeles",
    supportEmail: "support@northstar.example",
    brandTokens: {
      brand: {
        primary: "#B85C38",
        onPrimary: "#FFFFFF",
        surface: "#FFFDF8",
        onSurface: "#2A1B16",
        background: "#F3E3D3",
        accent: "#E5A24F",
      },
      type: {
        displayFamily: "Playfair Display",
        bodyFamily: "Manrope",
        displayCase: "title",
        displayTracking: "-0.03em",
      },
      shape: {
        radius: 12,
        cardRadius: 16,
        buttonStyle: "rounded",
      },
      assets: {
        logoMark: "https://placehold.co/160x160/B85C38/FFFFFF?text=NS",
        logoWord:
          "https://placehold.co/480x120/B85C38/FFFFFF?text=Northstar",
        passArt:
          "https://placehold.co/1200x630/E5A24F/2A1B16?text=Northstar+Pass",
      },
    },
    draftTokens: {},
    configVersion: 1,
    vocabulary: {
      venue: "clubhouse",
      venuePlural: "clubhouses",
      catalog: "collection",
      catalogItem: "offering",
      member: "guest",
      memberPlural: "guests",
      benefit: "perk",
      pass: "pass",
    },
    features: { loyalty: false, events: true, reservations: false },
    homeLayout: "hero_pass",
    tabs: ["home", "locations", "benefits", "profile"],
    posProvider: "manual",
    posConfig: {},
  },
  {
    id: "00000000-0000-4000-8000-000000000002",
    slug: "b",
    name: "Cinder Society",
    status: "active" as const,
    timezone: "America/New_York",
    supportEmail: "hello@cinder.example",
    brandTokens: {
      brand: {
        primary: "#FF2D55",
        onPrimary: "auto",
        surface: "#121212",
        onSurface: "#F8F8F8",
        background: "#050505",
        accent: "#00E5A8",
      },
      type: {
        displayFamily: "Space Mono",
        bodyFamily: "IBM Plex Sans",
        displayCase: "uppercase",
        displayTracking: "0.12em",
      },
      shape: {
        radius: 2,
        cardRadius: 4,
        buttonStyle: "square",
      },
      assets: {
        logoMark: "https://placehold.co/160x160/FF2D55/FFFFFF?text=CS",
        logoWord:
          "https://placehold.co/480x120/FF2D55/FFFFFF?text=Cinder+Society",
        passArt:
          "https://placehold.co/1200x630/00E5A8/050505?text=Cinder+Pass",
      },
    },
    draftTokens: {},
    configVersion: 7,
    vocabulary: {
      venue: "house",
      venuePlural: "houses",
      catalog: "catalog",
      catalogItem: "item",
      member: "patron",
      memberPlural: "patrons",
      benefit: "privilege",
      pass: "pass",
    },
    features: { loyalty: true, events: false, reservations: true, waitlist: true },
    homeLayout: "catalog_first",
    tabs: ["catalog", "pass", "schedule", "account"],
    posProvider: "manual",
    posConfig: {},
  },
  {
    id: "00000000-0000-4000-8000-000000000003",
    slug: "hammer-burger",
    name: "Hammer Burger",
    status: "active" as const,
    timezone: "America/Los_Angeles",
    supportEmail: "hello@hammerburger.example",
    brandTokens: {
      brand: {
        primary: "#E33B24",
        onPrimary: "#FFFFFF",
        surface: "#FFF7E8",
        onSurface: "#211711",
        background: "#F3D79B",
        accent: "#1E5F4B",
      },
      type: {
        displayFamily: "Anton",
        bodyFamily: "Inter",
        displayCase: "uppercase",
        displayTracking: "0.02em",
      },
      shape: {
        radius: 8,
        cardRadius: 12,
        buttonStyle: "rounded",
      },
      assets: {
        logoMark: "https://placehold.co/160x160/E33B24/FFFFFF?text=HB",
        logoWord:
          "https://placehold.co/480x120/E33B24/FFFFFF?text=Hammer+Burger",
        passArt:
          "https://placehold.co/1200x630/F3D79B/211711?text=Hammer+Burger+Pass",
      },
    },
    draftTokens: {},
    configVersion: 1,
    vocabulary: {
      venue: "location",
      venuePlural: "locations",
      catalog: "menu",
      catalogItem: "menu item",
      member: "member",
      memberPlural: "members",
      benefit: "member benefit",
      pass: "member pass",
    },
    features: {
      loyalty: true,
      events: false,
      reservations: false,
      waitlist: false,
      locations: true,
      memberships: true,
    },
    homeLayout: "hero_pass",
    tabs: ["home", "menu", "locations", "pass", "profile"],
    posProvider: "manual",
    posConfig: {},
  },
];

async function seed(): Promise<void> {
  for (const tenant of seedTenants) {
    await db
      .insert(tenants)
      .values(tenant)
      .onConflictDoUpdate({
        target: tenants.slug,
        set: {
          name: tenant.name,
          status: tenant.status,
          timezone: tenant.timezone,
          supportEmail: tenant.supportEmail,
          brandTokens: tenant.brandTokens,
          draftTokens: tenant.draftTokens,
          configVersion: tenant.configVersion,
          vocabulary: tenant.vocabulary,
          features: tenant.features,
          homeLayout: tenant.homeLayout,
          tabs: tenant.tabs,
          posProvider: tenant.posProvider,
          posConfig: tenant.posConfig,
          updatedAt: new Date(),
        },
      });
  }

  const locationsToSeed = [
    {
      id: "00000000-0000-4000-8000-000000000101",
      tenantId: seedTenants[0].id,
      name: "Harbor House",
      kind: "fixed" as const,
      address: "101 Harbor Way",
      lat: 37.8044,
      lng: -122.2712,
      timezone: seedTenants[0].timezone,
      active: true,
      sortOrder: 0,
    },
    {
      id: "00000000-0000-4000-8000-000000000201",
      tenantId: seedTenants[1].id,
      name: "Cinder Loft",
      kind: "fixed" as const,
      address: "22 Mercer Street",
      lat: 40.7421,
      lng: -74.0059,
      timezone: seedTenants[1].timezone,
      active: true,
      sortOrder: 0,
    },
    {
      id: "00000000-0000-4000-8000-000000000301",
      tenantId: seedTenants[2].id,
      name: "Downtown Santa Ana",
      kind: "fixed" as const,
      address: "201 N Broadway, Santa Ana, CA 92701",
      lat: 33.7455,
      lng: -117.8677,
      timezone: seedTenants[2].timezone,
      active: true,
      sortOrder: 0,
    },
    {
      id: "00000000-0000-4000-8000-000000000302",
      tenantId: seedTenants[2].id,
      name: "The Truck",
      kind: "mobile" as const,
      address: "Santa Ana, CA",
      lat: 33.749,
      lng: -117.868,
      timezone: seedTenants[2].timezone,
      active: true,
      sortOrder: 1,
    },
  ];

  for (const location of locationsToSeed) {
    await db
      .insert(locations)
      .values(location)
      .onConflictDoUpdate({
        target: locations.id,
        set: {
          tenantId: location.tenantId,
          name: location.name,
          kind: location.kind,
          address: location.address,
          lat: location.lat,
          lng: location.lng,
          timezone: location.timezone,
          active: location.active,
          sortOrder: location.sortOrder,
        },
      });
  }

  const schedulesToSeed = [
    {
      id: "00000000-0000-4000-8000-000000000111",
      tenantId: seedTenants[0].id,
      locationId: locationsToSeed[0].id,
      weekday: 2,
      venueName: "Harbor House",
      address: "101 Harbor Way",
      startTime: "09:00",
      endTime: "17:00",
      active: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000211",
      tenantId: seedTenants[1].id,
      locationId: locationsToSeed[1].id,
      weekday: 4,
      venueName: "Cinder Loft",
      address: "22 Mercer Street",
      startTime: "10:00",
      endTime: "19:00",
      active: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000311",
      tenantId: seedTenants[2].id,
      locationId: "00000000-0000-4000-8000-000000000302",
      weekday: 2,
      venueName: "The Truck",
      address: "Downtown Santa Ana",
      startTime: "11:30",
      endTime: "14:30",
      active: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000312",
      tenantId: seedTenants[2].id,
      locationId: "00000000-0000-4000-8000-000000000302",
      weekday: 4,
      venueName: "The Truck",
      address: "South Coast Metro, Santa Ana",
      startTime: "11:30",
      endTime: "14:30",
      active: true,
    },
    {
      id: "00000000-0000-4000-8000-000000000313",
      tenantId: seedTenants[2].id,
      locationId: "00000000-0000-4000-8000-000000000302",
      weekday: 6,
      venueName: "The Truck",
      address: "Downtown Santa Ana",
      startTime: "12:00",
      endTime: "16:00",
      active: true,
    },
  ];

  for (const schedule of schedulesToSeed) {
    await db
      .insert(locationSchedule)
      .values(schedule)
      .onConflictDoUpdate({
        target: locationSchedule.id,
        set: {
          tenantId: schedule.tenantId,
          locationId: schedule.locationId,
          weekday: schedule.weekday,
          venueName: schedule.venueName,
          address: schedule.address,
          startTime: schedule.startTime,
          endTime: schedule.endTime,
          active: schedule.active,
        },
      });
  }

  const membershipSeed = seedTenants.flatMap((tenant, tenantIndex) => {
    const prefix = `${tenantIndex + 1}`.padStart(2, "0");
    const memberId = `00000000-0000-4000-8000-0000000004${prefix}`;
    const standardPlanId = `00000000-0000-4000-8000-0000000005${prefix}`;
    const plusPlanId = `00000000-0000-4000-8000-0000000006${prefix}`;
    const membershipId = `00000000-0000-4000-8000-0000000007${prefix}`;

    return {
      member: {
        id: memberId,
        tenantId: tenant.id,
        name: "Sample Member",
        email: `member@${tenant.slug}.example`,
        status: "active",
      },
      plans: [
        {
          id: standardPlanId,
          tenantId: tenant.id,
          name: "Standard Membership",
          description: "Ongoing member access.",
          status: "active",
          active: true,
          benefits: [
            { key: "member_access", label: "Member access" },
            { key: "member_updates", label: "Member updates" },
          ],
        },
        {
          id: plusPlanId,
          tenantId: tenant.id,
          name: "Plus Membership",
          description: "Expanded member access.",
          status: "active",
          active: true,
          benefits: [
            { key: "expanded_access", label: "Expanded access" },
            { key: "priority_support", label: "Priority support" },
          ],
        },
      ],
      membership: {
        id: membershipId,
        tenantId: tenant.id,
        memberId,
        planId: standardPlanId,
        status: "active",
        startsAt: new Date("2024-01-01T00:00:00.000Z"),
        currentPeriodStart: new Date("2024-01-01T00:00:00.000Z"),
        currentPeriodEnd: new Date("2099-12-31T23:59:59.000Z"),
      },
      entitlement: {
        id: `00000000-0000-4000-8000-0000000008${prefix}`,
        tenantId: tenant.id,
        memberId,
        membershipId,
        key: "member_access",
        status: "active",
        startsAt: new Date("2024-01-01T00:00:00.000Z"),
        endsAt: new Date("2099-12-31T23:59:59.000Z"),
      },
      pass: {
        id: `00000000-0000-4000-8000-0000000009${prefix}`,
        tenantId: tenant.id,
        memberId,
        membershipId,
        status: "active",
        code: `PASS-${tenant.slug.toUpperCase()}-001`,
        issuedAt: new Date("2024-01-01T00:00:00.000Z"),
        expiresAt: new Date("2099-12-31T23:59:59.000Z"),
      },
    };
  });

  for (const seedData of membershipSeed) {
    await db.insert(members).values(seedData.member).onConflictDoUpdate({
      target: members.id,
      set: {
        tenantId: seedData.member.tenantId,
        name: seedData.member.name,
        email: seedData.member.email,
        status: seedData.member.status,
        updatedAt: new Date(),
      },
    });

    for (const plan of seedData.plans) {
      await db.insert(plans).values(plan as never).onConflictDoUpdate({
        target: plans.id,
        set: plan as never,
      });
    }

    await db.insert(memberships).values(seedData.membership as never).onConflictDoUpdate({
      target: memberships.id,
      set: seedData.membership as never,
    });
    await db.insert(entitlements).values(seedData.entitlement as never).onConflictDoUpdate({
      target: entitlements.id,
      set: seedData.entitlement as never,
    });
    await db.insert(passes).values(seedData.pass as never).onConflictDoUpdate({
      target: passes.id,
      set: seedData.pass as never,
    });
  }
}

seed()
  .then(async () => {
    await pool.end();
  })
  .catch(async (error: unknown) => {
    console.error(error);
    await pool.end();
    process.exitCode = 1;
  });