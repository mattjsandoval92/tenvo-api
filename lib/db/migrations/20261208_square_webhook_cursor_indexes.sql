-- Index the per-merchant and program/restaurant-wide cursor lookups that run on
-- every member balance read. Matches lib/db/src/schema/square.ts. Additive and safe to re-run.
CREATE INDEX IF NOT EXISTS square_webhook_events_merchant_cursor
  ON square_webhook_events(tenant_id,environment,merchant_id,id);
CREATE INDEX IF NOT EXISTS square_webhook_events_program_cursor
  ON square_webhook_events(tenant_id,environment,merchant_id,id)
  WHERE scope IN ('program','tenant');
