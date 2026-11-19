import { pool } from "@workspace/db";
import { RewardsTestError, verifySandbox, square } from "./provider";
import { WORKSPACE_KEY, withWorkspaceLock, operationDto, workspace } from "./store";

// No seller connection table or production provider is reachable from this module.
export async function readWorkspaceMigration() {
  const rows = await pool.query(`SELECT w.id,w.merchant_id,w.location_id,w.program_id,w.retired_at,
    (SELECT count(*)::int FROM rewards_test_operations o WHERE o.workspace_id=w.id) AS operation_count,
    (SELECT count(*)::int FROM rewards_test_operations o WHERE o.workspace_id=w.id
      AND o.state IN ('pending','needs_review')) AS unresolved_count
    FROM rewards_test_workspaces w WHERE w.environment='sandbox' AND w.synthetic=true
    ORDER BY w.created_at DESC`);
  return { workspaces: rows.rows.map(w => ({
    id: w.id, merchantId: w.merchant_id, locationId: w.location_id, programId: w.program_id,
    retiredAt: w.retired_at, operationCount: w.operation_count, unresolvedCount: w.unresolved_count,
  })) };
}

export async function readWorkspaceHistory(id: string) {
  const ws = await pool.query(`SELECT id FROM rewards_test_workspaces
    WHERE id=$1 AND environment='sandbox' AND synthetic=true`, [id]);
  if (!ws.rowCount) throw new RewardsTestError("TEST_WORKSPACE_NOT_FOUND", "Synthetic workspace not found.", 404);
  return { operations: (await pool.query(`SELECT * FROM rewards_test_operations
    WHERE workspace_id=$1 ORDER BY created_at DESC`, [id])).rows.map(operationDto) };
}

export async function retireWorkspace(id: string, staffId: string) {
  // Uses the same advisory lock as submissions, retries, recovery and provisioning.
  return withWorkspaceLock(id, async client => {
    await client.query("BEGIN");
    try {
      const row = await client.query(`SELECT id FROM rewards_test_workspaces
        WHERE id=$1 AND key=$2 AND retired_at IS NULL AND environment='sandbox' AND synthetic=true FOR UPDATE`,
      [id, WORKSPACE_KEY]);
      if (!row.rowCount) throw new RewardsTestError("TEST_WORKSPACE_RETIRED", "Refresh the workspace before retiring it.", 409);
      const unresolved = await client.query(`SELECT id FROM rewards_test_operations
        WHERE workspace_id=$1 AND (state IN ('pending','needs_review') OR lease_expires_at>now()) LIMIT 1`, [id]);
      if (unresolved.rowCount) throw new RewardsTestError("TEST_MIGRATION_UNRESOLVED",
        "Reconcile pending or uncertain operations using the old Sandbox credentials before retirement. No records were changed.", 409);
      await client.query("UPDATE rewards_test_devices SET revoked_at=COALESCE(revoked_at,now()) WHERE workspace_id=$1", [id]);
      await client.query("UPDATE rewards_test_pairings SET expires_at=LEAST(expires_at,now()) WHERE workspace_id=$1", [id]);
      await client.query(`UPDATE rewards_test_workspaces SET key=$2,retired_at=now(),retired_by=$3 WHERE id=$1`,
        [id, WORKSPACE_KEY + ":retired:" + id, staffId]);
      await client.query("COMMIT");
      return { retired: true, workspaceId: id };
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  });
}

// Reconciliation is observation only: never calls retry/resume, creates a payment,
// awards points, or dismisses an uncertain operation merely to permit retirement.
export async function reconcileWorkspace(id: string) {
  const ws = await workspace();
  if (ws.id !== id) throw new RewardsTestError("TEST_WORKSPACE_MISMATCH", "Only the current workspace can be reconciled.", 409);
  return withWorkspaceLock(id, async client => {
    const verified = await verifySandbox();
    if (verified.program.id !== ws.program_id) throw new RewardsTestError("SANDBOX_PROGRAM_MISMATCH", "Restore the original Sandbox configuration before reconciliation.", 409);
    const pending = await client.query(`SELECT * FROM rewards_test_operations WHERE workspace_id=$1
      AND state IN ('pending','needs_review') ORDER BY created_at`, [id]);
    for (const op of pending.rows) {
      if (!op.order_id || op.lease_expires_at && +new Date(op.lease_expires_at) > Date.now()) continue;
      const order = (await square(`/v2/orders/${encodeURIComponent(op.order_id)}`)).order;
      if (!order || order.id !== op.order_id || order.location_id !== ws.location_id
        || order.customer_id !== ws.customer_id || order.state !== "COMPLETED"
        || order.net_amount_due_money?.amount !== 0) continue;
      if (op.kind === "purchase" && order.total_money?.amount !== op.amount_cents) continue;
      if (op.payment_id) {
        const payment = (await square(`/v2/payments/${encodeURIComponent(op.payment_id)}`)).payment;
        if (payment?.status !== "COMPLETED" || payment.order_id !== op.order_id
          || payment.location_id !== ws.location_id || payment.amount_money?.currency !== "USD") continue;
      } else if (op.kind !== "redeem" || order.total_money?.amount !== 0) continue;
      if (op.kind === "redeem") {
        if (!op.reward_id) continue;
        const reward = (await square(`/v2/loyalty/rewards/${encodeURIComponent(op.reward_id)}`)).reward;
        if (reward?.status !== "REDEEMED" || reward.loyalty_account_id !== ws.account_id
          || reward.order_id !== op.order_id || reward.reward_tier_id !== op.tier_id) continue;
      }
      if (!op.earn_confirmed) {
        const result = await square("/v2/loyalty/events/search", {
          query: { filter: { loyalty_account_filter: { loyalty_account_id: ws.account_id } } },
        });
        const earned = result.events?.some((event: any) => event.loyalty_account_id === ws.account_id
          && event.type === "ACCUMULATE_POINTS" && event.accumulate_points?.order_id === op.order_id);
        if (!earned) continue;
      }
      await client.query(`UPDATE rewards_test_operations SET state='confirmed',earn_confirmed=true,
        error_code=NULL,lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1 AND workspace_id=$2`, [op.id, id]);
    }
    return readWorkspaceMigration();
  });
}
