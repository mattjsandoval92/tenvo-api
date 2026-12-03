-- Cold Beer Tracker tables. Additive and safe to re-run. Mirrors lib/db/src/schema/cold-beer.ts.
-- Apply to managed development to align it before a publish; never run as startup or build-time DDL.
CREATE TABLE IF NOT EXISTS cbt_businesses (
 tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
 website text NOT NULL DEFAULT 'https://wewantcoldbeer.com',
 synthetic boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS cbt_bars (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES cbt_businesses(tenant_id) ON DELETE CASCADE,
 name text NOT NULL, city text NOT NULL DEFAULT '', address text NOT NULL DEFAULT '',
 lat double precision, lng double precision, verification text NOT NULL DEFAULT 'unverified'
 CHECK(verification IN ('unverified','verified','disputed')), source_key text NOT NULL,
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,source_key),
 CHECK ((lat IS NULL AND lng IS NULL) OR (lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180))
);
CREATE TABLE IF NOT EXISTS cbt_readings (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, bar_id uuid NOT NULL,
 source_key text NOT NULL, source text NOT NULL, temperature double precision NOT NULL,
 unit text CHECK(unit IN ('C','F')), measured_at timestamptz,
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,source_key),
 FOREIGN KEY(tenant_id,bar_id) REFERENCES cbt_bars(tenant_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS cbt_partners (
 tenant_id uuid NOT NULL, bar_id uuid NOT NULL, enrolled boolean NOT NULL DEFAULT true,
 PRIMARY KEY(tenant_id,bar_id), FOREIGN KEY(tenant_id,bar_id) REFERENCES cbt_bars(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS cbt_locations (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, bar_id uuid NOT NULL, name text NOT NULL, active boolean NOT NULL DEFAULT true,
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,bar_id) REFERENCES cbt_partners(tenant_id,bar_id)
);
CREATE TABLE IF NOT EXISTS cbt_assignments (
 tenant_id uuid NOT NULL, staff_id uuid NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE, location_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,staff_id,location_id), FOREIGN KEY(tenant_id,location_id) REFERENCES cbt_locations(tenant_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS cbt_offers (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES cbt_businesses(tenant_id),
 name text NOT NULL, config jsonb NOT NULL, status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','test')),
 version integer NOT NULL DEFAULT 1, PRIMARY KEY(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS cbt_redemptions (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, offer_id uuid NOT NULL,
 member_id uuid NOT NULL REFERENCES members(id), location_id uuid NOT NULL, staff_id uuid NOT NULL REFERENCES staff_users(id),
 request_key uuid NOT NULL, period_key text NOT NULL, redeemed_at timestamptz NOT NULL, balance jsonb NOT NULL,
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,request_key),
 FOREIGN KEY(tenant_id,offer_id) REFERENCES cbt_offers(tenant_id,id),
 FOREIGN KEY(tenant_id,location_id) REFERENCES cbt_locations(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS cbt_redemption_caps ON cbt_redemptions(tenant_id,offer_id,member_id,period_key);
CREATE TABLE IF NOT EXISTS cbt_posts (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES cbt_businesses(tenant_id),
 author_id uuid NOT NULL REFERENCES members(id), parent_id uuid, topic text NOT NULL, body text NOT NULL,
 status text NOT NULL DEFAULT 'visible' CHECK(status IN ('visible','hidden','removed','deleted')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), FOREIGN KEY(tenant_id,parent_id) REFERENCES cbt_posts(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS cbt_feed ON cbt_posts(tenant_id,created_at,id);
CREATE TABLE IF NOT EXISTS cbt_member_controls (
 tenant_id uuid NOT NULL REFERENCES cbt_businesses(tenant_id), member_id uuid NOT NULL REFERENCES members(id),
 moderator boolean NOT NULL DEFAULT false, suspended_until timestamptz, PRIMARY KEY(tenant_id,member_id)
);
CREATE TABLE IF NOT EXISTS cbt_blocks (
 tenant_id uuid NOT NULL, member_id uuid NOT NULL REFERENCES members(id), author_id uuid NOT NULL REFERENCES members(id),
 PRIMARY KEY(tenant_id,member_id,author_id), CHECK(member_id<>author_id)
);
CREATE TABLE IF NOT EXISTS cbt_reactions (
 tenant_id uuid NOT NULL, post_id uuid NOT NULL, member_id uuid NOT NULL REFERENCES members(id), reaction text NOT NULL,
 PRIMARY KEY(tenant_id,post_id,member_id), FOREIGN KEY(tenant_id,post_id) REFERENCES cbt_posts(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS cbt_reports (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, post_id uuid NOT NULL, member_id uuid NOT NULL REFERENCES members(id),
 reason text NOT NULL, status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,post_id,member_id),
 FOREIGN KEY(tenant_id,post_id) REFERENCES cbt_posts(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS cbt_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, tenant_id uuid NOT NULL, actor_id uuid NOT NULL,
 action text NOT NULL, entity_id text, details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cbt_rate_limits (
 tenant_id uuid NOT NULL, actor_id uuid NOT NULL, bucket text NOT NULL, window_key bigint NOT NULL, count integer NOT NULL DEFAULT 1,
 PRIMARY KEY(tenant_id,actor_id,bucket,window_key)
);
CREATE TABLE IF NOT EXISTS cbt_stores (
 tenant_id uuid PRIMARY KEY REFERENCES cbt_businesses(tenant_id), website text NOT NULL DEFAULT 'wewantcoldbeer.com',
 domain text, status text NOT NULL DEFAULT 'disconnected' CHECK(status IN ('disconnected','mock_connected','revoked')),
 generation integer NOT NULL DEFAULT 0, displayed_products jsonb NOT NULL DEFAULT '[]',
 CHECK(domain IS NULL OR domain ~ '^[a-z0-9][a-z0-9-]*[.]myshopify[.]com$')
);
CREATE TABLE IF NOT EXISTS cbt_carts (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES cbt_stores(tenant_id), member_id uuid NOT NULL REFERENCES members(id),
 generation integer NOT NULL, provider_id text NOT NULL, checkout_url text NOT NULL, lines jsonb NOT NULL, PRIMARY KEY(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS cbt_readings_latest ON cbt_readings(tenant_id,bar_id,measured_at);
CREATE INDEX IF NOT EXISTS cbt_audit_tenant ON cbt_audit(tenant_id,id);
-- Earlier sandbox databases forced every business to be synthetic.
ALTER TABLE cbt_businesses DROP CONSTRAINT IF EXISTS cbt_businesses_synthetic_check;
