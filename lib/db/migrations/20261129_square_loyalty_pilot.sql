-- Additive: live Square Loyalty pilot eligibility (disabled by default, empty tester list).
CREATE TABLE IF NOT EXISTS square_loyalty_pilots (
  tenant_id uuid PRIMARY KEY CONSTRAINT square_loyalty_pilots_tenant_id_tenants_id_fk REFERENCES tenants(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS square_loyalty_pilot_members (
  tenant_id uuid NOT NULL CONSTRAINT square_loyalty_pilot_members_tenant_id_tenants_id_fk REFERENCES tenants(id) ON DELETE CASCADE,
  member_id uuid NOT NULL CONSTRAINT square_loyalty_pilot_members_member_id_members_id_fk REFERENCES members(id) ON DELETE CASCADE,
  added_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT square_loyalty_pilot_members_tenant_id_member_id_pk PRIMARY KEY (tenant_id, member_id)
);
CREATE INDEX IF NOT EXISTS square_loyalty_pilot_members_member ON square_loyalty_pilot_members (member_id);
