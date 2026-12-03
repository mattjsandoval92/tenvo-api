import { pool, type PoolClient } from "@workspace/db";
import type { Request, Response, NextFunction } from "express";
import type { TenantRequest } from "../server/request-context";
import { z } from "zod";

export const uuid = z.string().uuid();
export const text = (max = 200) => z.string().trim().min(1).max(max).refine(v => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v), "Control characters are not allowed");
export class CbtError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export type Actor = { tenantId: string; id: string; role: "owner" | "staff" | "member" };
export const fail = (status: number, message: string): never => { throw new CbtError(status, message); };
export async function transaction<T>(fn: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try { await c.query("BEGIN"); const result = await fn(c); await c.query("COMMIT"); return result; }
  catch(e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
}
export type Capability = "directory" | "offers" | "community" | "store";
export const CAPABILITIES: readonly Capability[] = ["directory", "offers", "community", "store"];
// Offers and the store still run on synthetic/mock rules only, so a live business cannot switch them on yet.
export const LIVE_CAPABILITIES: readonly Capability[] = ["directory", "community"];

/** True only inside the disposable database created by scripts/src/cbt-sandbox.mjs. */
export async function isSandbox(): Promise<boolean> {
  if (process.env.NODE_ENV === "production" || !/^tenvo_cbt_test_[a-f0-9]{32}$/.test(process.env.CBT_ISOLATED_DATABASE ?? "")) return false;
  const result = await pool.query("SELECT current_database() AS name");
  return result.rows[0]?.name === process.env.CBT_ISOLATED_DATABASE;
}
export async function assertSandbox() {
  if (!(await isSandbox())) fail(404, "Not available");
}
/**
 * What an enrolled business may use.
 * - A synthetic business inside the disposable sandbox database gets everything (test fixtures only).
 * - Any other business needs `features.coldBeer.<capability> = true` on its tenant, and only
 *   LIVE_CAPABILITIES are honoured. This holds in every environment, the sandbox included.
 */
export async function capabilities(tenantId: string): Promise<Set<Capability>> {
  const row = (await pool.query(
    "SELECT b.synthetic, t.features->'coldBeer' AS config FROM cbt_businesses b JOIN tenants t ON t.id=b.tenant_id WHERE b.tenant_id=$1 AND t.status='active'",
    [tenantId],
  )).rows[0];
  if (!row) return new Set();
  if (row.synthetic === true && await isSandbox()) return new Set(CAPABILITIES);
  const config = row.config && typeof row.config === "object" ? row.config as Record<string, unknown> : {};
  return new Set(LIVE_CAPABILITIES.filter(c => config[c] === true));
}
export async function authorize(tenantId: string, capability?: Capability) {
  const granted = await capabilities(tenantId);
  if (!granted.size || (capability && !granted.has(capability))) fail(403, "Cold Beer Tracker business access required");
}
/** Whether this business holds real records. Sandbox businesses are always synthetic. */
export async function isSynthetic(tenantId: string): Promise<boolean> {
  const row = (await pool.query("SELECT synthetic FROM cbt_businesses WHERE tenant_id=$1", [tenantId])).rows[0];
  return row?.synthetic !== false;
}
export const actor = (req: TenantRequest): Actor => ({
  tenantId: req.tenantId!, id: (req as TenantRequest & {memberId?:string}).memberId ?? req.session?.staffUserId!,
  // A platform administrator working inside a selected business acts as its owner.
  role: (req as TenantRequest & {memberId?:string}).memberId ? "member" : req.session?.staffRole === "owner" || req.session?.staffRole === "platform_admin" ? "owner" : "staff",
});
export function owner(a: Actor) { if(a.role !== "owner") fail(403, "Owner access required"); }
export async function memberOf(c: PoolClient | typeof pool, tenantId: string, memberId: string) {
  const r = await c.query("SELECT 1 FROM members WHERE tenant_id=$1 AND id=$2", [tenantId,memberId]);
  if(!r.rowCount) fail(404,"Member not found");
}
export async function audit(c: PoolClient | typeof pool, a: Actor, action: string, entity: string, details: object = {}) {
  await c.query("INSERT INTO cbt_audit(tenant_id,actor_id,action,entity_id,details) VALUES($1,$2,$3,$4,$5)", [a.tenantId,a.id,action,entity,JSON.stringify(details)]);
}
export async function rate(c: PoolClient, a: Actor, bucket: string, limit: number) {
  const window = Math.floor(Date.now()/60000);
  const row = await c.query(`INSERT INTO cbt_rate_limits(tenant_id,actor_id,bucket,window_key) VALUES($1,$2,$3,$4)
    ON CONFLICT(tenant_id,actor_id,bucket,window_key) DO UPDATE SET count=cbt_rate_limits.count+1 RETURNING count`, [a.tenantId,a.id,bucket,window]);
  if(row.rows[0].count>limit) fail(429,"Please wait before trying again");
}
export function endpoint(fn: (req: TenantRequest, res: Response) => Promise<unknown>) {
  return async (req: Request,res: Response,next: NextFunction) => {
    try { await fn(req as TenantRequest,res); }
    catch(e) {
      if(e instanceof z.ZodError) { res.status(400).json({message:"Invalid input",issues:e.issues.map(i=>({path:i.path,message:i.message}))}); return; }
      if(e instanceof CbtError) { res.status(e.status).json({message:e.message}); return; }
      req.log?.error({operation:"cbt_request",code:(e as {code?:string}).code},"Cold Beer Tracker request failed");
      res.status(500).json({message:"Unable to complete this request"});
    }
  };
}
export const pagination = z.object({page:z.coerce.number().int().min(1).max(10000).default(1), pageSize:z.coerce.number().int().min(1).max(100).default(25)});
