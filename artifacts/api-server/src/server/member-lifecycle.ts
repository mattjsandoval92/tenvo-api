import { pool, type PoolClient } from "@workspace/db";

let ready: Promise<void> | undefined;
export function ensureMemberDeletion(): Promise<void> {
  return ready ??= pool.query(`CREATE TABLE IF NOT EXISTS member_deletion_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    member_id uuid UNIQUE REFERENCES members(id) ON DELETE SET NULL,
    member_digest text NOT NULL,
    mode text NOT NULL CHECK (mode IN ('period_end','immediate')),
    status text NOT NULL CHECK (status IN ('preparing','scheduled','completed')),
    scheduled_for timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    next_attempt_at timestamptz NOT NULL DEFAULT now()
  ); ALTER TABLE member_deletion_requests ADD COLUMN IF NOT EXISTS member_digest text; CREATE INDEX IF NOT EXISTS member_deletion_due_idx ON member_deletion_requests(next_attempt_at)
    WHERE status <> 'completed'`).then(() => undefined).catch(e => {ready=undefined;throw e;});
}

// Shared across Checkout creation, deletion, workers and different server instances.
// Never release a pooled connection with a session advisory lock still attached.
export async function withMemberLifecycleLock<T>(tenantId: string, memberId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensureMemberDeletion();
  const client=await pool.connect();
  const key=`member-lifecycle:${tenantId}:${memberId}`;
  let broken=false;
  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[key]);
    return await work(client);
  } finally {
    try {await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[key]);}
    catch {broken=true;}
    client.release(broken);
  }
}
export async function assertMemberCanSubscribe(client: PoolClient, tenantId: string, memberId: string) {
  const row=(await client.query(`SELECT m.id,r.id AS deletion_id FROM members m
    LEFT JOIN member_deletion_requests r ON r.member_id=m.id AND r.tenant_id=m.tenant_id
    WHERE m.tenant_id=$1 AND m.id=$2`,[tenantId,memberId])).rows[0];
  if(!row || row.deletion_id) throw Object.assign(new Error('Account deletion is in progress. New memberships are unavailable.'),{status:409,code:'ACCOUNT_DELETION_PENDING'});
}
