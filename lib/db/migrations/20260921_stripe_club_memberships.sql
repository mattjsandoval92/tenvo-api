BEGIN;

ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS stripe_account_id text,
  ADD COLUMN IF NOT EXISTS stripe_price_id text,
  ADD COLUMN IF NOT EXISTS stripe_paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS stripe_last_paid_invoice_id text,
  ADD COLUMN IF NOT EXISTS stripe_paid_event_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS stripe_status_event_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS stripe_subscription_event_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false;

-- The historical watermark mixed payment and subscription notifications. Keep
-- it as a conservative legacy status watermark while separating new event types.
UPDATE memberships
SET stripe_status_event_created_at = stripe_event_created_at
WHERE payment_source = 'stripe'
  AND stripe_event_created_at IS NOT NULL
  AND stripe_status_event_created_at IS NULL;

-- Preserve the connected-account scope of existing legacy Stripe memberships.
UPDATE memberships AS m
SET stripe_account_id = t.stripe_account_id
FROM tenants AS t
WHERE m.tenant_id = t.id
  AND m.payment_source = 'stripe'
  AND m.external_subscription_id IS NOT NULL
  AND m.stripe_account_id IS NULL
  AND t.stripe_account_id IS NOT NULL;

DROP INDEX IF EXISTS memberships_external_subscription_id_idx;
CREATE UNIQUE INDEX IF NOT EXISTS memberships_stripe_account_subscription_idx
  ON memberships (stripe_account_id, external_subscription_id);
CREATE UNIQUE INDEX IF NOT EXISTS memberships_external_subscription_id_legacy_idx
  ON memberships (external_subscription_id)
  WHERE stripe_account_id IS NULL AND external_subscription_id IS NOT NULL;

COMMIT;