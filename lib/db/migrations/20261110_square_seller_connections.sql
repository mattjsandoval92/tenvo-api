-- Additive only. No changes to members, tenant mode, entitlements or other providers.
CREATE TABLE IF NOT EXISTS tenant_square_connections (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  environment text NOT NULL CONSTRAINT square_environment_check CHECK (environment IN ('sandbox','production')),
  generation integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'disconnected',
  merchant_id text,
  merchant_name text,
  application_id text,
  access_ciphertext text,
  refresh_ciphertext text,
  authorized_by uuid,
  expires_at timestamptz,
  token_issued_at timestamptz,
  permissions jsonb NOT NULL DEFAULT '[]',
  locations jsonb NOT NULL DEFAULT '[]',
  selected_location_ids jsonb NOT NULL DEFAULT '[]',
  loyalty jsonb NOT NULL DEFAULT '{"status":"not_checked","programId":null,"locationIds":[]}',
  last_checked_at timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,environment)
);
CREATE UNIQUE INDEX IF NOT EXISTS square_active_merchant_environment
  ON tenant_square_connections(environment,merchant_id) WHERE merchant_id IS NOT NULL AND status <> 'disconnected';
CREATE TABLE IF NOT EXISTS square_oauth_states (
  state_hash text PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  environment text NOT NULL CONSTRAINT square_state_environment_check CHECK (environment IN ('sandbox','production')),
  owner_id uuid NOT NULL,
  session_hash text NOT NULL,
  generation integer NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS square_oauth_states_expiry ON square_oauth_states(expires_at);
