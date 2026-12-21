-- Loyalty pilot week 2: Apple Wallet and Google Wallet cards for points members.
-- One wallet card per member per business. The serial number and token are random and only
-- ever shown to the member's own wallet app.
CREATE TABLE IF NOT EXISTS wallet_passes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  serial_number text NOT NULL UNIQUE CHECK (serial_number ~ '^[A-Za-z0-9_-]{16,64}$'),
  auth_token text NOT NULL CHECK (length(auth_token) >= 16),
  last_points bigint NOT NULL DEFAULT 0,
  google_object_issued boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS wallet_passes_tenant_member_idx ON wallet_passes(tenant_id, member_id);

-- Apple Wallet registers each device that holds a card, so a points change can tell it to refresh.
CREATE TABLE IF NOT EXISTS wallet_device_registrations (
  device_library_id text NOT NULL CHECK (length(device_library_id) BETWEEN 1 AND 128),
  serial_number text NOT NULL REFERENCES wallet_passes(serial_number) ON DELETE CASCADE,
  push_token text NOT NULL CHECK (length(push_token) BETWEEN 1 AND 256),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_library_id, serial_number)
);
CREATE INDEX IF NOT EXISTS wallet_device_registrations_serial_idx ON wallet_device_registrations(serial_number);
