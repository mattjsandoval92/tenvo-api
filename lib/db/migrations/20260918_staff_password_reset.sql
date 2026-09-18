BEGIN;

ALTER TABLE staff_users
  ADD COLUMN IF NOT EXISTS password_version integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS staff_password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_user_id uuid NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  consumed_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS staff_password_reset_tokens_hash_idx
  ON staff_password_reset_tokens(token_hash);

CREATE INDEX IF NOT EXISTS staff_password_reset_tokens_staff_created_idx
  ON staff_password_reset_tokens(staff_user_id, created_at);

COMMIT;