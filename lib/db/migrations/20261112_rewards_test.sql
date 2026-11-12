CREATE TABLE IF NOT EXISTS rewards_test_workspaces (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key text NOT NULL UNIQUE,
 environment text NOT NULL DEFAULT 'sandbox', synthetic boolean NOT NULL DEFAULT true,
 merchant_id text NOT NULL, location_id text NOT NULL, program_id text NOT NULL,
 account_id text, customer_id text, provision_key uuid NOT NULL DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT rewards_test_workspace_is_sandbox CHECK(environment='sandbox' AND synthetic=true)
);
CREATE TABLE IF NOT EXISTS rewards_test_pairings (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES rewards_test_workspaces(id) ON DELETE CASCADE,
 code_hash text NOT NULL UNIQUE, name text NOT NULL, created_by uuid NOT NULL, device_minutes integer NOT NULL,
 expires_at timestamptz NOT NULL, consumed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rewards_test_devices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES rewards_test_workspaces(id) ON DELETE CASCADE,
 token_hash text NOT NULL UNIQUE, name text NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rewards_test_operations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES rewards_test_workspaces(id) ON DELETE CASCADE,
 device_id uuid REFERENCES rewards_test_devices(id), request_key uuid NOT NULL, fingerprint text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('purchase','redeem')), amount_cents integer NOT NULL CHECK(amount_cents BETWEEN 100 AND 10000),
 tier_id text, state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','confirmed','failed','needs_review')),
 order_id text, payment_id text, reward_id text, earn_confirmed boolean NOT NULL DEFAULT false,
 error_code text, attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS rewards_test_request_unique ON rewards_test_operations(workspace_id,request_key);
CREATE TABLE IF NOT EXISTS rewards_test_throttle (bucket text PRIMARY KEY, count integer NOT NULL, expires_at timestamptz NOT NULL);
