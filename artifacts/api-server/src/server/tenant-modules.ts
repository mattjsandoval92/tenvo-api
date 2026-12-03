/** Database loaders for per-business modules. Pure settings live in ./tenant-module-config. */
import { pool } from "@workspace/db";
import { activeClub, LEGACY_HAMMER_MODULES, parseModules, type ModuleKey, type TenantModules } from "./tenant-module-config";
export * from "./tenant-module-config";

type Queryable = { query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }> };

export async function loadTenantModules(
  tenantId: string | undefined | null,
  query: Queryable = pool,
): Promise<{ name: string; modules: TenantModules } | null> {
  if (!tenantId) return null;
  const result = await query.query("SELECT name, features->'modules' AS modules FROM tenants WHERE id=$1", [tenantId]);
  const row = result.rows[0];
  return row ? { name: row.name, modules: parseModules(row.modules) } : null;
}

export async function hasModule(tenantId: string | undefined | null, key: ModuleKey, query: Queryable = pool) {
  const loaded = await loadTenantModules(tenantId, query);
  return !!loaded?.modules[key].enabled;
}

export async function clubPreset(tenantId: string | undefined | null, query: Queryable = pool) {
  const loaded = await loadTenantModules(tenantId, query);
  return loaded ? activeClub(loaded.modules).preset : null;
}

/**
 * One-time move of Hammer Burger's hard-coded features into module settings. It only touches a
 * business that has no `modules` yet, so it never overwrites what a platform admin has set.
 * This is the single place that still names the legacy slug.
 */
export async function backfillLegacyModules(query: Queryable = pool) {
  await query.query(
    `UPDATE tenants SET features = COALESCE(features,'{}'::jsonb) || jsonb_build_object('modules',$1::jsonb)
     WHERE slug = 'hammer-burger' AND NOT (COALESCE(features,'{}'::jsonb) ? 'modules')`,
    [JSON.stringify(LEGACY_HAMMER_MODULES)],
  );
}

