import { presetOf } from "./tenant-modules";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  locationSchedule,
  locations,
  members,
  plans,
  tenants,
  type Member,
  type Tenant,
} from "@workspace/db/schema";
import type { PublicTenantConfig } from "../shared/types";
import { normalizeBrandTokens } from "./brand-manager";
import { getTenantSocialSettings } from "./social-settings";
import { publicSocialPosts } from "./instagram-connection";

function compatibleHomeLayout(homeLayout: string): string {
  if (homeLayout === "sunlit-welcome") return "hero_pass";
  if (homeLayout === "neon-catalog") return "catalog_first";
  return homeLayout;
}

export async function getTenantById(tenantId: string): Promise<Tenant | undefined> {
  return db.query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
  });
}

export async function getPublicTenantConfig(
  tenantId: string,
): Promise<PublicTenantConfig | undefined> {
  const tenant = await getTenantById(tenantId);
  if (!tenant || tenant.status !== "active") {
    return undefined;
  }

  const activeLocations = await db.query.locations.findMany({
    where: and(eq(locations.tenantId, tenantId), eq(locations.active, true)),
    orderBy: [asc(locations.sortOrder), asc(locations.name)],
  });

  const schedules = await db.query.locationSchedule.findMany({
    where: and(
      eq(locationSchedule.tenantId, tenantId),
      eq(locationSchedule.active, true),
    ),
    orderBy: [asc(locationSchedule.weekday), asc(locationSchedule.startTime)],
  });
  const activePlans = await db.query.plans.findMany({
    where: and(eq(plans.tenantId, tenantId), eq(plans.active, true), eq(plans.program, tenant.operatingMode)),
    orderBy: [asc(plans.sortOrder), asc(plans.name)],
  });
  const socialSettings = await getTenantSocialSettings(tenantId);

  return {
    name: tenant.name,
    brand_tokens: normalizeBrandTokens(tenant.brandTokens, presetOf(tenant.features)),
    vocabulary: tenant.vocabulary,
    operating_mode: tenant.operatingMode,
    features: tenant.operatingMode === "club"
      ? { ...tenant.features, points: false, rewards: false, redemptions: false, pos: false }
      : tenant.features,
    home_layout: compatibleHomeLayout(tenant.homeLayout),
    tabs: tenant.tabs,
    config_version: tenant.configVersion,
    socials: {
      show_on_home: socialSettings.showOnHome,
      show_follow_button: socialSettings.showFollowButton,
      profiles: socialSettings.profiles,
      posts: await publicSocialPosts(tenantId, socialSettings),
    },
    plans: activePlans.map((plan) => ({
      id: plan.id,
      name: plan.name,
      description: plan.description,
      price_cents: plan.priceCents,
      billing_cadence: plan.billingCadence,
      benefits: plan.benefits,
    })),
    locations: activeLocations.map((location) => ({
      id: location.id,
      name: location.name,
      kind: location.kind,
      address: location.address,
      lat: location.lat,
      lng: location.lng,
      timezone: location.timezone,
      schedules: schedules
        .filter((schedule) => schedule.locationId === location.id)
        .map((schedule) => ({
          id: schedule.id,
          weekday: schedule.weekday,
          venue_name: schedule.venueName,
          address: schedule.address,
          start_time: schedule.startTime,
          end_time: schedule.endTime,
        })),
    })),
  };
}

export async function listMembers(tenantId: string): Promise<Member[]> {
  return db.query.members.findMany({
    where: eq(members.tenantId, tenantId),
    orderBy: [asc(members.name)],
  });
}

export async function getMember(
  tenantId: string,
  memberId: string,
): Promise<Member | undefined> {
  return db.query.members.findFirst({
    where: and(eq(members.tenantId, tenantId), eq(members.id, memberId)),
  });
}