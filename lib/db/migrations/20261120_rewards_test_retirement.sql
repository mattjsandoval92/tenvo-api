-- Additive only. Existing workspace/history rows and all seller tables are untouched.
ALTER TABLE rewards_test_workspaces ADD COLUMN IF NOT EXISTS retired_at timestamptz;
ALTER TABLE rewards_test_workspaces ADD COLUMN IF NOT EXISTS retired_by uuid;
