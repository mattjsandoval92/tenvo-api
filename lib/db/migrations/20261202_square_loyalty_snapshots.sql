-- Additive only: shared Square Loyalty balance snapshots and shared Square
-- rate-limit back-off for every API instance. Creates two new tables and one
-- index. Does not rename, alter or drop any existing table, and writes no rows.
-- Safe to run more than once.
CREATE TABLE IF NOT EXISTS square_loyalty_snapshots (
  environment text NOT NULL,
  tenant_id uuid NOT NULL CONSTRAINT square_loyalty_snapshots_tenant_id_tenants_id_fk REFERENCES tenants(id) ON DELETE CASCADE,
  merchant_id text NOT NULL,
  generation integer NOT NULL,
  program_id text NOT NULL,
  phone_digest text NOT NULL,
  loyalty_account_id text NOT NULL,
  balance integer NOT NULL,
  lifetime_points integer,
  expiring_point_deadlines jsonb NOT NULL DEFAULT '[]'::jsonb,
  customer_id text,
  event_cursor bigint NOT NULL,
  confirmed_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT square_loyalty_snapshots_pk PRIMARY KEY (environment, tenant_id, merchant_id, generation, program_id, phone_digest),
  CONSTRAINT square_loyalty_snapshots_environment_check CHECK (environment IN ('sandbox','production'))
);
CREATE INDEX IF NOT EXISTS square_loyalty_snapshots_tenant
  ON square_loyalty_snapshots (tenant_id, environment);
CREATE TABLE IF NOT EXISTS square_rate_limits (
  authorization_key text PRIMARY KEY,
  environment text NOT NULL,
  until timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT square_rate_limits_environment_check CHECK (environment IN ('sandbox','production'))
);
