-- Isolated Square Sandbox invalidations for the synthetic Rewards-test workspace.
-- No tenant, member, account balance, point delta or raw Square payload is stored.
CREATE TABLE IF NOT EXISTS rewards_test_webhook_events (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES rewards_test_workspaces(id) ON DELETE CASCADE,
  environment text NOT NULL DEFAULT 'sandbox' CONSTRAINT rewards_test_webhook_events_sandbox_only CHECK (environment = 'sandbox'),
  merchant_id text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL CONSTRAINT rewards_test_webhook_events_type_check CHECK (event_type IN (
    'loyalty.event.created',
    'loyalty.account.created',
    'loyalty.account.updated',
    'loyalty.account.deleted',
    'loyalty.program.created',
    'loyalty.program.updated',
    'loyalty.promotion.created',
    'loyalty.promotion.updated'
  )),
  event_created_at timestamptz NOT NULL,
  loyalty_account_id text,
  scope text NOT NULL CONSTRAINT rewards_test_webhook_events_scope_check CHECK (scope IN ('account','program')),
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS rewards_test_webhook_events_environment_event_id
  ON rewards_test_webhook_events(environment,event_id);
CREATE INDEX IF NOT EXISTS rewards_test_webhook_events_workspace_cursor
  ON rewards_test_webhook_events(workspace_id,environment,id);
CREATE INDEX IF NOT EXISTS rewards_test_webhook_events_account_cursor
  ON rewards_test_webhook_events(workspace_id,environment,loyalty_account_id,id);
