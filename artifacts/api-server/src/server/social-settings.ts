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
    "Instagram is not authorized for automatic syncing. A Meta app integration and an owner connection flow must be configured first. A saved profile URL does not connect an account.",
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
