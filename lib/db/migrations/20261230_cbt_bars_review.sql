-- When each Cold Beer bar was added, for the "New" badge. Add-only; existing bars stay NULL (not new).
ALTER TABLE cbt_bars ADD COLUMN IF NOT EXISTS created_at timestamptz;

-- Bars spreadsheet uploads held for review before they change anything. Add-only.
CREATE TABLE IF NOT EXISTS cbt_csv_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES cbt_businesses(tenant_id) ON DELETE CASCADE,
  file_name text NOT NULL DEFAULT '',
  csv text NOT NULL,
  options jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CONSTRAINT cbt_csv_uploads_status_check CHECK (status IN ('pending','approved','discarded')),
  uploaded_by uuid,
  uploaded_by_name text NOT NULL DEFAULT '',
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_by_name text,
  decided_at timestamptz,
  result jsonb
);
CREATE INDEX IF NOT EXISTS cbt_csv_uploads_tenant ON cbt_csv_uploads(tenant_id, status, uploaded_at);
