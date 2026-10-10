BEGIN;

CREATE TABLE IF NOT EXISTS tenant_social_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  settings jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO tenant_social_settings (tenant_id, settings)
SELECT id,
  '{"showOnHome":false,"showFollowButton":true,"profiles":[{"platform":"instagram","url":"https://www.instagram.com/hammer.burger/"}],"posts":[]}'::jsonb
FROM tenants
WHERE slug = 'hammer-burger'
ON CONFLICT (tenant_id) DO NOTHING;

COMMIT;
