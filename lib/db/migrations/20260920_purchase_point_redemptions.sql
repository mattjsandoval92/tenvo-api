BEGIN;
CREATE TABLE IF NOT EXISTS purchase_point_redemptions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 location_id uuid NOT NULL REFERENCES locations(id) ON DELETE RESTRICT,
 staff_user_id uuid REFERENCES staff_users(id) ON DELETE SET NULL,
 reward_id text NOT NULL,
 points integer NOT NULL CHECK (points > 0),
 idempotency_key text NOT NULL,
 fingerprint text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS purchase_point_redemptions_tenant_idem_idx ON purchase_point_redemptions(tenant_id,idempotency_key);
CREATE INDEX IF NOT EXISTS purchase_point_redemptions_member_time_idx ON purchase_point_redemptions(tenant_id,member_id,created_at);
COMMIT;