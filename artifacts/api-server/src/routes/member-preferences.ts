/* Member contact preferences for app tenants (Cold Beer first): ZIP code, email and text-message
   marketing opt-ins, and which push notification topics the member wants.
   Opt-ins default to off and are only turned on by the member. Every change to an opt-in is also
   written to member_consent_events with the wording version and where it happened, so the business
   can show when and how someone agreed (needed for text-message marketing). */
import { Router } from 'express';
import { pool } from '@workspace/db';
import { requireMember, requireStaff, type AuthenticatedMemberRequest } from '../middlewares/auth';
import type { TenantRequest } from '../server/request-context';

export const memberPreferencesRouter = Router();

export const PUSH_TOPICS = ['coldSpots', 'events', 'club', 'updates'] as const;
export type PushTopic = typeof PUSH_TOPICS[number];
const SOURCES = ['app_signup', 'app_account'] as const;

export async function ensureMemberPreferences() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS member_marketing_preferences (
      member_id uuid PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
      tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      zip text,
      email_opt_in boolean NOT NULL DEFAULT false,
      email_opt_in_at timestamptz,
      sms_opt_in boolean NOT NULL DEFAULT false,
      sms_opt_in_at timestamptz,
      push_topics jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS member_marketing_preferences_tenant_idx ON member_marketing_preferences(tenant_id);
    CREATE TABLE IF NOT EXISTS member_consent_events (
      id bigserial PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      channel text NOT NULL,
      granted boolean NOT NULL,
      consent_version text NOT NULL,
      source text NOT NULL,
      destination text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS member_consent_events_member_idx ON member_consent_events(tenant_id, member_id, created_at);
    -- When the member asked to hear first about the business's club (Cold Beer Club early access). Null = not on the list.
    ALTER TABLE member_marketing_preferences ADD COLUMN IF NOT EXISTS club_early_access_at timestamptz;
  `);
}

type Row = { zip: string | null; email_opt_in: boolean; email_opt_in_at: string | null; sms_opt_in: boolean; sms_opt_in_at: string | null; push_topics: Record<string, boolean> | null; club_early_access_at: string | null };
const COLS = 'zip,email_opt_in,email_opt_in_at,sms_opt_in,sms_opt_in_at,push_topics,club_early_access_at';
// A topic the member never touched counts as on.
const topicsView = (raw: Record<string, boolean> | null | undefined) => Object.fromEntries(PUSH_TOPICS.map((t) => [t, raw?.[t] !== false])) as Record<PushTopic, boolean>;
const view = (r: Row | undefined) => ({
  zip: r?.zip ?? null,
  emailOptIn: !!r?.email_opt_in, emailOptInAt: r?.email_opt_in_at ?? null,
  smsOptIn: !!r?.sms_opt_in, smsOptInAt: r?.sms_opt_in_at ?? null,
  topics: topicsView(r?.push_topics),
  clubEarlyAccess: !!r?.club_early_access_at, clubEarlyAccessAt: r?.club_early_access_at ?? null,
});

memberPreferencesRouter.use('/me/preferences', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

memberPreferencesRouter.get('/me/preferences', requireMember, async (req: AuthenticatedMemberRequest, res, next) => {
  try {
    const row = (await pool.query<Row>(`SELECT ${COLS} FROM member_marketing_preferences WHERE member_id=$1 AND tenant_id=$2`, [req.memberId, req.tenantId])).rows[0];
    res.json({ preferences: view(row) });
  } catch (e) { next(e); }
});

memberPreferencesRouter.patch('/me/preferences', requireMember, async (req: AuthenticatedMemberRequest, res, next) => {
  const b = req.body;
  if (!b || typeof b !== 'object' || Array.isArray(b)) { res.status(400).json({ error: 'INVALID_PREFERENCES', message: 'A preferences object is required.' }); return; }
  const allowed = ['zip', 'emailOptIn', 'smsOptIn', 'topics', 'clubEarlyAccess', 'consentVersion', 'source'];
  if (Object.keys(b).some((k) => !allowed.includes(k))) { res.status(400).json({ error: 'INVALID_PREFERENCES', message: 'Unknown preference.' }); return; }
  let zip: string | null | undefined;
  if (Object.hasOwn(b, 'zip')) {
    if (b.zip === null || b.zip === '') zip = null;
    else if (typeof b.zip === 'string' && /^\d{5}$/.test(b.zip.trim())) zip = b.zip.trim();
    else { res.status(400).json({ error: 'INVALID_ZIP', message: 'Enter a 5-digit ZIP code.' }); return; }
  }
  for (const k of ['emailOptIn', 'smsOptIn', 'clubEarlyAccess']) if (Object.hasOwn(b, k) && typeof b[k] !== 'boolean') { res.status(400).json({ error: 'INVALID_PREFERENCES', message: 'Opt-ins must be on or off.' }); return; }
  const consentChange = Object.hasOwn(b, 'emailOptIn') || Object.hasOwn(b, 'smsOptIn');
  if (consentChange && (typeof b.consentVersion !== 'string' || !/^[a-z0-9-]{3,60}$/.test(b.consentVersion) || !SOURCES.includes(b.source))) {
    res.status(400).json({ error: 'INVALID_CONSENT', message: 'Consent changes need the wording version and where they were made.' }); return;
  }
  let topics: Partial<Record<PushTopic, boolean>> | undefined;
  if (Object.hasOwn(b, 'topics')) {
    if (!b.topics || typeof b.topics !== 'object' || Array.isArray(b.topics) || Object.entries(b.topics).some(([k, v]) => !PUSH_TOPICS.includes(k as PushTopic) || typeof v !== 'boolean')) {
      res.status(400).json({ error: 'INVALID_TOPICS', message: 'Unknown notification topic.' }); return;
    }
    topics = b.topics;
  }
  if (b.emailOptIn === true && !(req.member.contactEmail || req.member.email)) { res.status(400).json({ error: 'EMAIL_REQUIRED', message: 'Add an email address before turning on email offers.' }); return; }
  if (b.smsOptIn === true && !req.member.phone) { res.status(400).json({ error: 'PHONE_REQUIRED', message: 'Add a mobile number before turning on text offers.' }); return; }

  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('INSERT INTO member_marketing_preferences(member_id,tenant_id) VALUES($1,$2) ON CONFLICT(member_id) DO NOTHING', [req.memberId, req.tenantId]);
    const current = (await c.query<Row>(`SELECT ${COLS} FROM member_marketing_preferences WHERE member_id=$1 AND tenant_id=$2 FOR UPDATE`, [req.memberId, req.tenantId])).rows[0];
    if (!current) { await c.query('ROLLBACK'); res.status(404).json({ error: 'MEMBER_NOT_FOUND', message: 'Member not found.' }); return; }
    const next = {
      zip: zip === undefined ? current.zip : zip,
      email: typeof b.emailOptIn === 'boolean' ? b.emailOptIn : current.email_opt_in,
      sms: typeof b.smsOptIn === 'boolean' ? b.smsOptIn : current.sms_opt_in,
      topics: { ...(current.push_topics || {}), ...(topics || {}) },
    };
    // Joining keeps the first date; leaving clears it.
    const early = typeof b.clubEarlyAccess === 'boolean' ? b.clubEarlyAccess : null;
    await c.query(
      `UPDATE member_marketing_preferences SET zip=$3, email_opt_in=$4, email_opt_in_at=CASE WHEN $4 AND NOT email_opt_in THEN now() WHEN NOT $4 THEN NULL ELSE email_opt_in_at END,
         sms_opt_in=$5, sms_opt_in_at=CASE WHEN $5 AND NOT sms_opt_in THEN now() WHEN NOT $5 THEN NULL ELSE sms_opt_in_at END, push_topics=$6,
         club_early_access_at=CASE WHEN $7::boolean IS NULL THEN club_early_access_at WHEN $7 THEN COALESCE(club_early_access_at, now()) ELSE NULL END, updated_at=now()
       WHERE member_id=$1 AND tenant_id=$2`,
      [req.memberId, req.tenantId, next.zip, next.email, next.sms, JSON.stringify(next.topics), early],
    );
    const log = (channel: string, granted: boolean, destination: string | null) => c.query(
      'INSERT INTO member_consent_events(tenant_id,member_id,channel,granted,consent_version,source,destination) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [req.tenantId, req.memberId, channel, granted, b.consentVersion, b.source, destination]);
    if (typeof b.emailOptIn === 'boolean' && b.emailOptIn !== current.email_opt_in) await log('email', b.emailOptIn, req.member.contactEmail || req.member.email || null);
    if (typeof b.smsOptIn === 'boolean' && b.smsOptIn !== current.sms_opt_in) await log('sms', b.smsOptIn, req.member.phone || null);
    const row = (await c.query<Row>(`SELECT ${COLS} FROM member_marketing_preferences WHERE member_id=$1 AND tenant_id=$2`, [req.memberId, req.tenantId])).rows[0];
    await c.query('COMMIT');
    res.json({ preferences: view(row) });
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); next(e); } finally { c.release(); }
});

// Marketing list for the business owner: everyone, with their opt-ins and club early-access status, as CSV.
const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // keep spreadsheet formulas from running
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
memberPreferencesRouter.get('/admin/marketing/members.csv', requireStaff('manager'), async (req: TenantRequest, res, next) => {
  try {
    const rows = (await pool.query(
      `SELECT m.name, COALESCE(m.contact_email, m.email) AS email, m.phone, p.zip, COALESCE(p.email_opt_in,false) AS email_opt_in, p.email_opt_in_at,
              COALESCE(p.sms_opt_in,false) AS sms_opt_in, p.sms_opt_in_at, p.club_early_access_at, m.created_at
         FROM members m LEFT JOIN member_marketing_preferences p ON p.member_id=m.id AND p.tenant_id=m.tenant_id
        WHERE m.tenant_id=$1 AND NOT EXISTS (SELECT 1 FROM member_review_logins r WHERE r.member_id=m.id) ORDER BY m.created_at DESC`, [req.tenantId])).rows;
    const head = ['Name', 'Email', 'Phone', 'ZIP', 'Email offers', 'Email opt-in date', 'Text offers', 'Text opt-in date', 'Club early access', 'Club early access date', 'Joined'];
    const body = rows.map((r) => [r.name, r.email, r.phone, r.zip, r.email_opt_in ? 'Yes' : 'No', r.email_opt_in_at?.toISOString?.() ?? '', r.sms_opt_in ? 'Yes' : 'No', r.sms_opt_in_at?.toISOString?.() ?? '', r.club_early_access_at ? 'Yes' : 'No', r.club_early_access_at?.toISOString?.() ?? '', r.created_at?.toISOString?.() ?? ''].map(csvCell).join(','));
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="members-marketing.csv"');
    res.set('Cache-Control', 'no-store');
    res.send([head.join(','), ...body].join('\n'));
  } catch (e) { next(e); }
});

// Opt-in summary for the members list, keyed by member id.
export async function marketingFor(tenantId: string, memberIds: string[]) {
  if (!memberIds.length) return new Map<string, { zip: string | null; emailOptIn: boolean; smsOptIn: boolean; clubEarlyAccess: boolean }>();
  const rows = (await pool.query('SELECT member_id,zip,email_opt_in,sms_opt_in,club_early_access_at FROM member_marketing_preferences WHERE tenant_id=$1 AND member_id = ANY($2::uuid[])', [tenantId, memberIds])).rows;
  return new Map(rows.map((r) => [r.member_id as string, { zip: r.zip as string | null, emailOptIn: !!r.email_opt_in, smsOptIn: !!r.sms_opt_in, clubEarlyAccess: !!r.club_early_access_at }]));
}
