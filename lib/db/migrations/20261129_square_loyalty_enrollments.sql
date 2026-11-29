-- Additive only: in-app Square Loyalty enrollment operations for pilot testers.
-- Creates one new table and its indexes. Does not rename, alter or drop any existing
-- table, and writes no rows. Safe to run more than once.
CREATE TABLE IF NOT EXISTS square_loyalty_enrollments (
  tenant_id uuid NOT NULL CONSTRAINT square_loyalty_enrollments_tenant_id_tenants_id_fk REFERENCES tenants(id) ON DELETE CASCADE,
  environment text NOT NULL,
  member_id uuid NOT NULL CONSTRAINT square_loyalty_enrollments_member_id_members_id_fk REFERENCES members(id) ON DELETE CASCADE,
  merchant_id text NOT NULL,
  program_id text NOT NULL,
  phone text NOT NULL,
  operation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  state text NOT NULL DEFAULT 'searching',
  loyalty_account_id text,
  create_attempts integer NOT NULL DEFAULT 0,
  last_error text,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT square_loyalty_enrollments_tenant_id_environment_member_id_pk PRIMARY KEY (tenant_id, environment, member_id),
  CONSTRAINT square_loyalty_enrollments_environment_check CHECK (environment IN ('sandbox','production')),
  CONSTRAINT square_loyalty_enrollments_state_check CHECK (state IN ('searching','creating','linked','created','ambiguous','failed')),
  CONSTRAINT square_loyalty_enrollments_account_check CHECK ((state IN ('linked','created')) = (loyalty_account_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS square_loyalty_enrollments_merchant_phone
  ON square_loyalty_enrollments (environment, merchant_id, phone);
CREATE UNIQUE INDEX IF NOT EXISTS square_loyalty_enrollments_merchant_account
  ON square_loyalty_enrollments (environment, merchant_id, loyalty_account_id) WHERE loyalty_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS square_loyalty_enrollments_member
  ON square_loyalty_enrollments (member_id);
