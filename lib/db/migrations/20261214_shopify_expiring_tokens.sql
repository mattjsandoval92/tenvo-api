-- Shopify expiring offline tokens: the encrypted refresh token and both expiry times. Add-only.
ALTER TABLE tenant_shopify_connections ADD COLUMN IF NOT EXISTS refresh_ciphertext text;
ALTER TABLE tenant_shopify_connections ADD COLUMN IF NOT EXISTS token_expires_at timestamptz;
ALTER TABLE tenant_shopify_connections ADD COLUMN IF NOT EXISTS refresh_expires_at timestamptz;
