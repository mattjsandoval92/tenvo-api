-- Owner-written updates. Additive and safe to re-run. Mirrors lib/db/src/schema/posts.ts.
CREATE TABLE IF NOT EXISTS tenant_posts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 title text NOT NULL, body text NOT NULL, image_url text, link_url text,
 status text NOT NULL DEFAULT 'draft' CONSTRAINT tenant_posts_status_check CHECK(status IN ('draft','published')),
 published_at timestamptz,
 created_by uuid REFERENCES staff_users(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT tenant_posts_published_check CHECK(status <> 'published' OR published_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS tenant_posts_feed ON tenant_posts(tenant_id,status,published_at);
