BEGIN;
CREATE TABLE IF NOT EXISTS purchase_point_adjustments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 member_id uuid NOT NULL REFERENCES members(id), staff_user_id uuid REFERENCES staff_users(id) ON DELETE SET NULL,
 delta_units integer NOT NULL, reason text NOT NULL, before_units integer NOT NULL, after_units integer NOT NULL,
 idempotency_key text NOT NULL, fingerprint text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS purchase_point_adjustments_tenant_idem_idx ON purchase_point_adjustments(tenant_id,idempotency_key);
CREATE INDEX IF NOT EXISTS purchase_point_adjustments_member_time_idx ON purchase_point_adjustments(tenant_id,member_id,created_at);
CREATE TABLE IF NOT EXISTS pos_test_members (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 phone text NOT NULL, name text NOT NULL, points integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS pos_test_members_tenant_phone_idx ON pos_test_members(tenant_id,phone);
CREATE TABLE IF NOT EXISTS pos_test_transactions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 member_id uuid NOT NULL REFERENCES pos_test_members(id) ON DELETE CASCADE, action text NOT NULL, order_id text,
 delta_points integer NOT NULL, idempotency_key text NOT NULL, fingerprint text NOT NULL DEFAULT '', details text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pos_test_transactions ADD COLUMN IF NOT EXISTS fingerprint text NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS pos_test_transactions_tenant_idem_idx ON pos_test_transactions(tenant_id,idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS pos_test_transactions_tenant_order_idx ON pos_test_transactions(tenant_id,order_id) WHERE order_id IS NOT NULL AND action='accrue';
CREATE INDEX IF NOT EXISTS pos_test_transactions_member_time_idx ON pos_test_transactions(tenant_id,member_id,created_at);
COMMIT;