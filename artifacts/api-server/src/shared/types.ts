import type { Plan, Tenant } from "./schema";

export interface AuthenticatedPrincipal {
  tenantId?: string;
  staffUserId?: string;
}

export interface HealthCheckResponse {
  status: "ok";
  baseUrls: {
    app: string;
    admin: string;
    api: string;
  };
}

export interface PublicTenantConfig {
  operating_mode: "loyalty" | "club";
  name: string;
  brand_tokens: Tenant["brandTokens"];
  vocabulary: Tenant["vocabulary"];
  features: Tenant["features"];
  home_layout: string;
  tabs: Tenant["tabs"];
  config_version: number;
  socials: {
    show_on_home: boolean;
    show_follow_button: boolean;
    profiles: Array<{ platform: string; url: string }>;
    posts: Array<{
      id: string;
      imageUrl: string;
      postUrl: string;
      caption: string;
      altText: string;
      visible: boolean;
    }>;
  };
  plans: Array<{
    id: string;
    name: string;
    description: string | null;
    price_cents: number;
    billing_cadence: Plan["billingCadence"];
    benefits: Plan["benefits"];
  }>;
  locations: Array<{
    id: string;
    name: string;
    kind: "fixed" | "mobile";
    address: string | null;
    lat: number | null;
    lng: number | null;
    timezone: string;
    schedules: Array<{
      id: string;
      weekday: number;
      venue_name: string;
      address: string | null;
      start_time: string;
      end_time: string;
    }>;
  }>;
}