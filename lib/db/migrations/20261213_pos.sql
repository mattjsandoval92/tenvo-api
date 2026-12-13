-- POS connections, one-time OAuth states and purchases from any point of sale. Matches lib/db/src/schema/pos.ts
-- and ensurePos() in artifacts/api-server/src/server/pos/clover.ts. Additive and safe to re-run.
CREATE TABLE IF NOT EXISTS tenant_pos_connections (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider text NOT NULL,
  merchant_id text,
  token_ciphertext text,
  refresh_ciphertext text,
  token_expires_at timestamptz,
  status text NOT NULL DEFAULT 'disconnected',
  connected_at timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, provider),
  CONSTRAINT tenant_pos_connections_status_check CHECK (status IN ('connected','disconnected','error'))
);
CREATE INDEX IF NOT EXISTS tenant_pos_connections_merchant ON tenant_pos_connections(provider, merchant_id);
CREATE TABLE IF NOT EXISTS pos_oauth_states (
  state_hash text PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider text NOT NULL,
  owner_id uuid NOT NULL,
  session_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE TABLE IF NOT EXISTS pos_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider text NOT NULL,
  external_id text NOT NULL,
  member_id uuid REFERENCES members(id) ON DELETE SET NULL,
  amount_cents integer NOT NULL,
  eligible_cents integer NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  occurred_at timestamptz NOT NULL,
  status text NOT NULL,
  points_units integer NOT NULL DEFAULT 0,
  reversed_units integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  CONSTRAINT pos_purchases_tenant_provider_external UNIQUE (tenant_id, provider, external_id),
  CONSTRAINT pos_purchases_status_check CHECK (status IN ('applied','unmatched','no_points','voided')),
  CONSTRAINT pos_purchases_amounts_check CHECK (amount_cents >= 0 AND eligible_cents >= 0 AND eligible_cents <= amount_cents)
);
CREATE INDEX IF NOT EXISTS pos_purchases_member ON pos_purchases(tenant_id, member_id);
