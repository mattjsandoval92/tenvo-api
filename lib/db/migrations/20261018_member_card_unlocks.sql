BEGIN;
CREATE TABLE IF NOT EXISTS member_card_unlocks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 theme_id text NOT NULL,
 source_key text NOT NULL,
 earned_at timestamptz NOT NULL DEFAULT now(),
 revealed_at timestamptz,
 UNIQUE(tenant_id,member_id,theme_id)
);
CREATE TABLE IF NOT EXISTS member_card_preferences (
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 selected_theme text NOT NULL DEFAULT 'gold',
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,member_id)
);
COMMIT;
