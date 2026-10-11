ALTER TABLE tenant_instagram_connections ADD COLUMN IF NOT EXISTS instagram_app_user_id text;
ALTER TABLE tenant_instagram_connections ADD COLUMN IF NOT EXISTS authorized_at timestamptz;
ALTER TABLE instagram_oauth_states ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS tenant_instagram_app_user_idx ON tenant_instagram_connections(instagram_app_user_id);
CREATE TABLE IF NOT EXISTS instagram_privacy_requests (
  request_hash text PRIMARY KEY,
  account_hash text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('deauthorize','data_deletion')),
  confirmation_code text UNIQUE NOT NULL,
  issued_at timestamptz NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS instagram_privacy_account_idx ON instagram_privacy_requests(account_hash,completed_at);
