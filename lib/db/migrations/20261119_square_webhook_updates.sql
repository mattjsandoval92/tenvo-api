-- Durable Square invalidation feed. Payloads and customer phone numbers are never stored.
CREATE TABLE IF NOT EXISTS square_webhook_events (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('sandbox','production')),
  merchant_id text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  event_created_at timestamptz NOT NULL,
  loyalty_account_id text,
  scope text NOT NULL CHECK (scope IN ('account','program','tenant')),
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS square_webhook_events_environment_event_id
  ON square_webhook_events(environment,event_id);
CREATE INDEX IF NOT EXISTS square_webhook_events_tenant_cursor
  ON square_webhook_events(tenant_id,environment,id);
CREATE INDEX IF NOT EXISTS square_webhook_events_account_cursor
  ON square_webhook_events(tenant_id,environment,loyalty_account_id,id);
