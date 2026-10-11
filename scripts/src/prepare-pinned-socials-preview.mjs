// Explicit additive schema preparation for the existing synthetic preview only.
// Does not change the preview DB, membership/billing rows, or launcher migration policy.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
const root = new URL("../../", import.meta.url);
const require = createRequire(new URL("lib/db/package.json", root));
const { Client } = require("pg");
const pinned = "tenvo_club_test_6a5b22e9f27a4252aa0747f77b9a5bdb";
if (process.env.NODE_ENV === "production" || ["1", "true"].includes(process.env.REPLIT_DEPLOYMENT)) {
  throw new Error("Socials preview preparation is disabled in production.");
}
const url = new URL(process.env.DATABASE_URL);
url.pathname = `/${pinned}`;
const client = new Client({ connectionString: url.href, application_name: "tenvo-socials-preview-schema" });
try {
  await client.connect();
  const result = await client.query(`SELECT current_database() AS name,
    EXISTS(SELECT 1 FROM tenants WHERE slug='hammer-burger' AND operating_mode='club') AS has_hammer,
    EXISTS(SELECT 1 FROM memberships m JOIN tenants t ON t.id=m.tenant_id
      WHERE t.slug='hammer-burger' AND m.status='active' AND m.payment_source='stripe') AS has_paid,
    EXISTS(SELECT 1 FROM webhook_events WHERE type='invoice.paid') AS has_invoice`);
  const row = result.rows[0];
  if (row?.name !== pinned || !row.has_hammer || !row.has_paid || !row.has_invoice) {
    throw new Error("Pinned synthetic preview identity/evidence did not match; no schema change was made.");
  }
  for (const migration of ["20261010_tenant_social_settings.sql", "20261011_instagram_login.sql", "20261011_instagram_privacy.sql"]) {
    await client.query(await readFile(new URL(`lib/db/migrations/${migration}`, root), "utf8"));
  }
  console.log("Prepared Socials/Instagram schema only in the verified pinned synthetic preview.");
} catch (error) {
  console.error("Socials preview schema preparation failed; database credentials and error details omitted.");
  process.exitCode = 1;
} finally { await client.end().catch(() => {}); }
