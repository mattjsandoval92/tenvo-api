-- Owner Shopify store connection (encrypted token) and one-time OAuth states. Matches ensureShopify()
-- in artifacts/api-server/src/server/shopify-connection.ts. Additive and safe to re-run.
CREATE TABLE IF NOT EXISTS tenant_shopify_connections (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  shop text,
  token_ciphertext text,
  scopes text,
  status text NOT NULL DEFAULT 'disconnected',
  generation integer NOT NULL DEFAULT 0,
  shop_name text,
  currency text,
  connected_at timestamptz,
  disconnected_at timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shopify_oauth_states (
  state_hash text PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL,
  session_hash text NOT NULL,
  shop text NOT NULL,
  generation integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS tenant_shopify_connections_shop ON tenant_shopify_connections(shop) WHERE status = 'connected';
