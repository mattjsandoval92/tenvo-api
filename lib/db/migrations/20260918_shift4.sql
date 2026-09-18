BEGIN;
CREATE TABLE IF NOT EXISTS shift4_connections (
 store_id text PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), enabled boolean NOT NULL DEFAULT false,
 certified boolean NOT NULL DEFAULT false, installed boolean NOT NULL DEFAULT false, rewards jsonb NOT NULL DEFAULT '[]',
 last_success_at timestamptz, last_failure_at timestamptz, last_error text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shift4_ledgers (tenant_id uuid PRIMARY KEY REFERENCES tenants(id),state jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS shift4_receipts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES tenants(id),signature text NOT NULL,response jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS shift4_receipts_signature_unique ON shift4_receipts(signature);
CREATE TABLE IF NOT EXISTS shift4_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES tenants(id),store_id text NOT NULL,operation text NOT NULL,outcome text NOT NULL,code text,member_id uuid,purchase_id text,earned_units text,spent_units text,created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS shift4_events_tenant_time ON shift4_events(tenant_id,created_at DESC);
COMMIT;