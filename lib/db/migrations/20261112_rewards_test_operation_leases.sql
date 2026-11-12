ALTER TABLE rewards_test_operations
  ADD COLUMN IF NOT EXISTS lease_token uuid,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz;
CREATE INDEX IF NOT EXISTS rewards_test_pending_due
  ON rewards_test_operations(workspace_id,next_attempt_at) WHERE state='pending';
