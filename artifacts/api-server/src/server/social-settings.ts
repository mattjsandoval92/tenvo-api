import { eq } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import { tenantSocialSettings, type TenantSocialSettings } from "@workspace/db/schema";

export const defaultSocialSettings: TenantSocialSettings = {
  showOnHome: false,
  showFollowButton: true,
  profiles: [],
  posts: [],
};

let schemaReady: Promise<void> | undefined;

export function ensureSocialSettings(): Promise<void> {
  schemaReady ??= (async () => {
    // Schema changes and tenant defaults belong in explicit migrations, never a public read.
    await pool.query("SELECT tenant_id FROM tenant_social_settings LIMIT 0");
    await pool.query("SELECT tenant_id FROM tenant_instagram_connections LIMIT 0");
    await pool.query("SELECT state_hash FROM instagram_oauth_states LIMIT 0");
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
