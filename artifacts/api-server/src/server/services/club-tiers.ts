import { activeClub, HAMMER_PRESET, parseModules } from "../tenant-modules";
import { and, eq, sql } from "drizzle-orm";
import { db, plans } from "@workspace/db";

export const hammerClubPlans = [
  {
    // The original Mug Club can be a complimentary legacy plan. Keep the paid
    // tier on a separate identifier so installation never converts its plan or
    // changes existing memberships.
    name: "Mug Club (Paid)",
    description:
      "Monthly Mug Club membership: your mug stays at HB and an extra 4 oz costs the same as the beer price. Get 10% off everything else, excluding existing discounts and happy hour. Merch and member events: details TBD.",
    priceCents: 1_500,
    billingCadence: "monthly" as const,
    benefits: [
      {
        key: "mug_club",
        label: "Mug stays at HB; extra 4 oz at the same beer price",
      },
      {
        key: "member_discount",
        label: "10% off everything else, excluding existing discounts and happy hour",
      },
      { key: "merch", label: "Merch details TBD" },
      { key: "member_events", label: "Member events details TBD" },
    ],
  },
  {
    name: "Burger Club (Paid)",
    description:
      "Monthly Burger Club membership: one free special monthly. Get 10% off everything else, excluding existing discounts and happy hour. Merch and member events: details TBD.",
    priceCents: 1_500,
    billingCadence: "monthly" as const,
    benefits: [
      { key: "burger_club", label: "One free special monthly" },
      {
        key: "member_discount",
        label: "10% off everything else, excluding existing discounts and happy hour",
      },
      { key: "merch", label: "Merch details TBD" },
      { key: "member_events", label: "Member events details TBD" },
    ],
  },
  {
    name: "Hammer Head VIP (Paid)",
    description:
      "Annual VIP membership includes both Mug Club and Burger Club benefits. Get 15% off everything else in place of the standard 10%, excluding existing discounts and happy hour. Merch and member events: details TBD.",
    priceCents: 30_000,
    billingCadence: "annual" as const,
    benefits: [
      { key: "mug_club", label: "Mug Club benefits" },
      { key: "burger_club", label: "Burger Club benefits" },
      {
        key: "vip_discount",
        label: "15% off everything else, excluding existing discounts and happy hour",
      },
      { key: "merch", label: "Merch details TBD" },
      { key: "member_events", label: "Member events details TBD" },
    ],
  },
];

export class ClubTierConflictError extends Error {
  readonly code = "CLUB_TIER_NAME_CONFLICT";
  readonly status = 409;

  constructor(readonly conflictingName: string) {
    super(`A conflicting plan already uses the ${conflictingName} name.`);
    this.name = "ClubTierConflictError";
  }
}

export class ClubTierTenantScopeError extends Error {
  readonly code = "CLUB_TIER_TENANT_NOT_ALLOWED";
  readonly status = 403;

  constructor() {
    super("There are no tier templates for this business yet. Create plans one at a time instead.");
    this.name = "ClubTierTenantScopeError";
  }
}

/**
 * Installs the paid Hammer club plans. Paid plan names are deliberately
 * distinct from legacy free plans; installation never overwrites or converts
 * a pre-existing plan or its memberships.
 */
export async function installHammerClubTiers(
  tenantId: string,
): Promise<{ plans: (typeof plans.$inferSelect)[]; created: boolean }> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:hammer-club-tiers`}))`,
    );
    const tenantResult = await tx.execute(sql`
      SELECT features->'modules' AS modules FROM tenants WHERE id = ${tenantId} LIMIT 1
    `);
    const tenant = tenantResult.rows[0] as { modules: unknown } | undefined;
    // The tier templates belong to the Hammer content pack.
    if (activeClub(parseModules(tenant?.modules)).preset !== HAMMER_PRESET) throw new ClubTierTenantScopeError();

    const installed: (typeof plans.$inferSelect)[] = [];
    let createdAny = false;
    for (const [sortOrder, definition] of hammerClubPlans.entries()) {
      const existing = await tx.query.plans.findFirst({
        where: and(
          eq(plans.tenantId, tenantId),
          eq(plans.name, definition.name),
        ),
      });
      if (existing) {
        const exact =
          existing.program === "club" &&
          existing.description === definition.description &&
          existing.priceCents === definition.priceCents &&
          existing.billingCadence === definition.billingCadence &&
          existing.active &&
          JSON.stringify(existing.benefits) === JSON.stringify(definition.benefits);
        if (!exact) throw new ClubTierConflictError(definition.name);
        installed.push(existing);
        continue;
      }

      const [plan] = await tx
        .insert(plans)
        .values({
          tenantId,
          program: "club",
          sortOrder,
          ...definition,
        })
        .returning();
      if (!plan) throw new Error("Club tier plan could not be created.");
      installed.push(plan);
      createdAny = true;
    }
    if (createdAny) {
      await tx.execute(sql`
        UPDATE tenants
        SET config_version = config_version + 1, updated_at = now()
        WHERE id = ${tenantId}
      `);
    }
    return { plans: installed, created: createdAny };
  });
}