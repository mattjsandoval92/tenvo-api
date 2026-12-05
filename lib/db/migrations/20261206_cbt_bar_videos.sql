-- One video per Cold Beer bar. Uploading a new video replaces the row. Additive and safe to re-run.
CREATE TABLE IF NOT EXISTS cbt_bar_videos (
 tenant_id uuid NOT NULL,
 bar_id uuid NOT NULL,
 url text NOT NULL,
 poster_url text,
 duration_seconds double precision,
 updated_at timestamp with time zone NOT NULL DEFAULT now(),
 updated_by uuid REFERENCES staff_users(id) ON DELETE SET NULL,
 PRIMARY KEY(tenant_id,bar_id),
 CONSTRAINT cbt_bar_videos_tenant_id_bar_id_fkey FOREIGN KEY(tenant_id,bar_id) REFERENCES cbt_bars(tenant_id,id) ON DELETE CASCADE,
 CONSTRAINT cbt_bar_videos_duration_check CHECK (duration_seconds IS NULL OR duration_seconds > 0)
);
