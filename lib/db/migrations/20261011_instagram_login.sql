CREATE TABLE IF NOT EXISTS tenant_instagram_connections (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  instagram_user_id text,
  username text,
  authorized_by uuid,
  token_ciphertext text,
  expires_at timestamptz,
  token_issued_at timestamptz,
  status text NOT NULL DEFAULT 'disconnected',
  generation integer NOT NULL DEFAULT 0,
  media jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_synced_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS instagram_oauth_states (
  state_hash text PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL,
  session_hash text NOT NULL,
  generation integer NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
