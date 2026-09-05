import { db, pool } from "@workspace/db";
import { locationSchedule, locations, tenants } from "@workspace/db/schema";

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
    homeLayout: "sunlit-welcome",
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
    homeLayout: "neon-catalog",
    tabs: ["catalog", "pass", "schedule", "account"],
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