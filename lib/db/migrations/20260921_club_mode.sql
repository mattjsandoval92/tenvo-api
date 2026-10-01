BEGIN;

ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS operating_mode text NOT NULL DEFAULT 'loyalty';
ALTER TABLE plans
  ADD COLUMN IF NOT EXISTS program text NOT NULL DEFAULT 'loyalty';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tenants_operating_mode_check'
  ) THEN
    ALTER TABLE tenants ADD CONSTRAINT tenants_operating_mode_check
      CHECK (operating_mode IN ('loyalty', 'club'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'plans_program_check'
  ) THEN
    ALTER TABLE plans ADD CONSTRAINT plans_program_check
      CHECK (program IN ('loyalty', 'club'));
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS member_identifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  member_id uuid REFERENCES members(id) ON DELETE SET NULL,
  lookup_code text NOT NULL CHECK (lookup_code ~ '^[0-9]{4}$'),
  qr_token text NOT NULL CHECK (length(qr_token) >= 32),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS member_identifiers_tenant_code_idx
  ON member_identifiers(tenant_id, lookup_code);
CREATE UNIQUE INDEX IF NOT EXISTS member_identifiers_tenant_qr_idx
  ON member_identifiers(tenant_id, qr_token);
CREATE UNIQUE INDEX IF NOT EXISTS member_identifiers_tenant_member_idx
  ON member_identifiers(tenant_id, member_id) WHERE member_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS club_check_ins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  checked_in_at timestamptz NOT NULL DEFAULT now(),
  staff_user_id uuid REFERENCES staff_users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS club_check_ins_tenant_event_member_idx
  ON club_check_ins(tenant_id, event_id, member_id);
CREATE INDEX IF NOT EXISTS club_check_ins_tenant_event_time_idx
  ON club_check_ins(tenant_id, event_id, checked_in_at);
CREATE INDEX IF NOT EXISTS club_check_ins_tenant_member_time_idx
  ON club_check_ins(tenant_id, member_id, checked_in_at);

CREATE TABLE IF NOT EXISTS club_lookup_rate_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('staff', 'ip')),
  key_hash text NOT NULL,
  window_started_at timestamptz NOT NULL,
  count integer NOT NULL DEFAULT 0 CHECK (count > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS club_lookup_rate_limits_scope_key_window_idx
  ON club_lookup_rate_limits(tenant_id, scope, key_hash, window_started_at);

COMMIT;