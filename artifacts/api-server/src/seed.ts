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
      primary: "#123B4A",
      accent: "#E6A15C",
      surface: "#F6F1E8",
    },
    draftTokens: {},
    configVersion: 1,
    vocabulary: {
      member: "Guest",
      members: "Guests",
      home: "Welcome",
    },
    features: { loyalty: false, events: true },
    homeLayout: "welcome",
    tabs: ["home", "locations", "profile"],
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
      primary: "#542B24",
      accent: "#B7D3C5",
      surface: "#F4EEE9",
    },
    draftTokens: {},
    configVersion: 7,
    vocabulary: {
      member: "Patron",
      members: "Patrons",
      home: "The Society",
    },
    features: { loyalty: false, reservations: true },
    homeLayout: "editorial",
    tabs: ["home", "schedule", "account"],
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