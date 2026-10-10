import { eq } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { tenantSocialSettings, type TenantSocialSettings } from "@workspace/db/schema";

export const defaultSocialSettings: TenantSocialSettings = {
  showOnHome: false,
  showFollowButton: true,
  profiles: [],
  posts: [],
};

export const instagramAuthorization = {
  status: "not_configured" as const,
  message:
    "Instagram is not connected. Curated public image and post links continue to work without OAuth. Automatic syncing is not available.",
  requiredSetup: [
    "Create and configure a Meta app with the Instagram Graph API product and the permissions required for the intended account type.",
    "Provide the Meta app ID and app secret through Replit Secrets, plus an exact OAuth redirect URI registered in Meta.",
    "Implement and secure the owner authorization/callback flow, tenant-scoped token storage, revocation, and token refresh before enabling account connection.",
    "An owner must authorize the Instagram professional account after the flow is implemented. Never enter an Instagram password here.",
  ],
};

let schemaReady: Promise<void> | undefined;

export function ensureSocialSettings(): Promise<void> {
  schemaReady ??= (async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS tenant_social_settings (
        tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
        settings jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await pool.query(
      `INSERT INTO tenant_social_settings (tenant_id, settings)
       SELECT id, $1::jsonb FROM tenants WHERE slug = 'hammer-burger'
       ON CONFLICT (tenant_id) DO NOTHING`,
      [JSON.stringify({
        ...defaultSocialSettings,
        profiles: [{ platform: "instagram", url: "https://www.instagram.com/hammer.burger/" }],
      })],
    );
  })();
  return schemaReady;
}

export async function getTenantSocialSettings(tenantId: string): Promise<TenantSocialSettings> {
  await ensureSocialSettings();
  const row = await db.query.tenantSocialSettings.findFirst({
    where: eq(tenantSocialSettings.tenantId, tenantId),
  });
  return row?.settings ?? defaultSocialSettings;
}
