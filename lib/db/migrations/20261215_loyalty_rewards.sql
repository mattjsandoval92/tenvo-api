-- Rewards each business sets for itself. A business with no rows keeps the
-- original starter rewards (Fries 150, Classic Burger 300), so nothing changes
-- for an existing business until its owner saves rewards of its own.
BEGIN;
CREATE TABLE IF NOT EXISTS loyalty_rewards (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 reward_key text NOT NULL CHECK (reward_key ~ '^[a-z0-9][a-z0-9-]{0,47}$'),
 name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
 description text CHECK (description IS NULL OR char_length(description) <= 160),
 points integer NOT NULL CHECK (points BETWEEN 1 AND 100000),
 active boolean NOT NULL DEFAULT true,
 sort_order integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS loyalty_rewards_tenant_key_idx ON loyalty_rewards(tenant_id, reward_key);
CREATE INDEX IF NOT EXISTS loyalty_rewards_tenant_sort_idx ON loyalty_rewards(tenant_id, sort_order);
COMMIT;
