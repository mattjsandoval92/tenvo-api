import { pool } from "@workspace/db";
import {
  LocalLoyaltyLedger,
  LoyaltyError,
  normalizePhone,
  type LedgerState,
  type Reward,
} from "./local-ledger";
import { LocalShift4Adapter } from "./local-adapter";
export const operations = [
  "/v1/configuration",
  "/v1/user",
  "/v1/rewards",
  "/v1/purchase/submit",
  "/v1/purchase/void",
];
const empty: LedgerState = {
  version: 1,
  balances: [],
  offers: [],
  purchases: [],
};

/** Credentials are verified before this service runs. All state and receipts commit together. */
export async function processShift4(
  path: string,
  body: any,
  signature: string,
) {
  if (
    !operations.includes(path) ||
    typeof body?.meta?.storeId !== "string" ||
    body.meta.storeId.length > 128
  )
    throw new LoyaltyError("INVALID_REQUEST");
  const store = body.meta.storeId;
  const client = await pool.connect();
  let tenant: string | undefined;
  try {
    await client.query("BEGIN");
    // Exclusive location lock precedes the tenant lock; avoids lock-upgrade deadlocks.
    const connection = (
      await client.query(
        "SELECT c.*, t.operating_mode FROM shift4_connections c JOIN tenants t ON t.id=c.tenant_id WHERE c.store_id=$1 AND t.status='active' FOR UPDATE OF c",
        [store],
      )
    ).rows[0];
    if (!connection) throw new LoyaltyError("UNKNOWN_LOCATION");
    if (connection.operating_mode !== "loyalty") throw new LoyaltyError("FEATURE_DISABLED_IN_CLUB_MODE");
    tenant = connection.tenant_id;
    if (!connection.enabled || !connection.installed || !connection.certified)
      throw new LoyaltyError("LOCATION_NOT_ACTIVE");
    await client.query(
      "INSERT INTO shift4_ledgers(tenant_id,state) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [tenant, empty],
    );
    const state = (
      await client.query(
        "SELECT state FROM shift4_ledgers WHERE tenant_id=$1 FOR UPDATE",
        [tenant],
      )
    ).rows[0].state as LedgerState;
    const receipt = (
      await client.query(
        "SELECT response FROM shift4_receipts WHERE signature=$1 AND tenant_id=$2",
        [signature, tenant],
      )
    ).rows[0];
    if (receipt) {
      await client.query("COMMIT");
      return receipt.response;
    }
    const rows = (
      await client.query(
        "SELECT id,name,phone,status FROM members WHERE tenant_id=$1",
        [tenant],
      )
    ).rows;
    const members = rows.map((m) => {
      let phone = "";
      try {
        phone = normalizePhone(m.phone ?? "");
      } catch {}
      return {
        tenantId: tenant!,
        id: m.id,
        name: m.name,
        phone,
        units: 0,
        active: m.status === "active",
      };
    });
    const rewards = (connection.rewards as Reward[]).map((r) => ({
      ...r,
      tenantId: tenant!,
    }));
    const ledger = new LocalLoyaltyLedger(
      { [store]: tenant! },
      members,
      rewards,
    );
    ledger.restoreState(state);
    const response = new LocalShift4Adapter(ledger, [store]).handle(path, body);
    // Preserve balances for members no longer active/phone-matchable; never erase their ledger.
    const next = ledger.exportState(),
      balances = new Map(state.balances);
    next.balances.forEach(([id, value]) => balances.set(id, value));
    next.balances = [...balances];
    await client.query(
      "UPDATE shift4_ledgers SET state=$2,updated_at=now() WHERE tenant_id=$1",
      [tenant, next],
    );
    await client.query(
      "INSERT INTO shift4_receipts(tenant_id,signature,response) VALUES($1,$2,$3)",
      [tenant, signature, response],
    );
    const id =
      (response as any)?.providerPurchaseId ?? body.purchaseGuid ?? null;
    const before = state.purchases.find(([, p]) => p.id === id)?.[1],
      after = next.purchases.find(([, p]) => p.id === id)?.[1];
    const changed = after && (!before || before.voided !== after.voided);
    await client.query(
      "INSERT INTO shift4_events(tenant_id,store_id,operation,outcome,member_id,purchase_id,earned_units,spent_units) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [
        tenant,
        store,
        path,
        changed ? "applied" : "accepted",
        after?.member ??
          (rows.some((m) => m.id === body.memberGuid) ? body.memberGuid : null),
        id,
        changed ? String(after.voided ? -after.earned : after.earned) : "0",
        changed ? String(after.voided ? -after.spent : after.spent) : "0",
      ],
    );
    await client.query(
      "UPDATE shift4_connections SET last_success_at=now(),last_error=NULL WHERE store_id=$1",
      [store],
    );
    await client.query("COMMIT");
    return response;
  } catch (error) {
    await client.query("ROLLBACK");
    if (tenant) {
      const code =
        error instanceof LoyaltyError ? error.code : "PROCESSING_FAILED";
      await client.query(
        "INSERT INTO shift4_events(tenant_id,store_id,operation,outcome,code) VALUES($1,$2,$3,'failed',$4)",
        [tenant, store, path, code],
      );
      await client.query(
        "UPDATE shift4_connections SET last_failure_at=now(),last_error=$2 WHERE store_id=$1",
        [store, code],
      );
    }
    throw error;
  } finally {
    client.release();
  }
}