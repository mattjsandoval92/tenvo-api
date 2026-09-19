BEGIN;

ALTER TABLE members
  ALTER COLUMN email DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS phone_verified_at timestamp with time zone;

CREATE UNIQUE INDEX IF NOT EXISTS members_tenant_verified_phone_idx
  ON members(tenant_id, phone)
  WHERE phone_verified_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS member_phone_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  member_id uuid REFERENCES members(id) ON DELETE CASCADE,
  phone text NOT NULL,
  purpose text NOT NULL,
  provider_verification_sid text,
  expires_at timestamp with time zone NOT NULL,
  consumed_at timestamp with time zone,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT member_phone_challenges_purpose_check
    CHECK (purpose IN ('login', 'link'))
);

CREATE INDEX IF NOT EXISTS member_phone_challenges_tenant_phone_purpose_created_idx
  ON member_phone_challenges(tenant_id, phone, purpose, created_at);

CREATE INDEX IF NOT EXISTS member_phone_challenges_member_purpose_created_idx
  ON member_phone_challenges(member_id, purpose, created_at);

COMMIT;