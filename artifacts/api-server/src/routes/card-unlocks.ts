import {clubPreset,HAMMER_PRESET} from '../server/tenant-modules';
import {sampleEventImages} from './event-sample-images';
import { Router, type IRouter } from 'express';
import { db, pool } from '@workspace/db';
import { sql } from 'drizzle-orm';
import type {TenantRequest} from '../server/request-context';
import { requireMember, requireStaff, type AuthenticatedMemberRequest } from '../middlewares/auth';

export async function ensureCardUnlocks(){await pool.query(`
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

`);}
const router: IRouter = Router();
router.get('/public/event-samples/:photo',(req,res)=>{const image=sampleEventImages[String(req.params.photo)];if(!image){res.sendStatus(404);return;}res.set({'Content-Type':'image/jpeg','Cache-Control':'public,max-age=86400'}).send(image)});
const included = new Set(['sapphire','rose','petrol','platinum','champagne','porcelain','titanium','gold','green','red','obsidian','opal']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
router.use('/me/card-unlocks', (_req, res, next) => {res.set('Cache-Control','no-store');next();});

// Derive only from persisted, distinct staff-confirmed event attendance. No
// member-supplied counts, RSVPs, demo state or payment status participate.
router.get('/me/card-unlocks', requireMember, async (req: AuthenticatedMemberRequest, res, next) => {
 try {
  const result = await db.transaction(async tx => {
   await tx.execute(sql`
    INSERT INTO member_card_unlocks(tenant_id,member_id,theme_id,source_key,earned_at)
    SELECT ${req.tenantId!}::uuid, ${req.memberId}::uuid, 'local', 'popup-passport:6', sixth.checked_in_at
    FROM (
     SELECT c.checked_in_at FROM club_check_ins c
     JOIN events e ON e.id=c.event_id AND e.tenant_id=c.tenant_id
     WHERE c.tenant_id=${req.tenantId!} AND c.member_id=${req.memberId} AND e.title NOT LIKE '[Sample]%'
     ORDER BY c.checked_in_at,c.event_id OFFSET 5 LIMIT 1
    ) sixth
    WHERE EXISTS(SELECT 1 FROM members WHERE id=${req.memberId} AND tenant_id=${req.tenantId!} AND status='active') AND EXISTS(SELECT 1 FROM tenants WHERE id=${req.tenantId!} AND features->'modules'->'club'->>'enabled'='true' AND features->'modules'->'club'->>'preset'=${HAMMER_PRESET})
    ON CONFLICT(tenant_id,member_id,theme_id) DO NOTHING
   `);
   const cards=await tx.execute(sql`SELECT id,theme_id AS "themeId",source_key AS "sourceKey",earned_at AS "earnedAt",revealed_at AS "revealedAt" FROM member_card_unlocks WHERE tenant_id=${req.tenantId!} AND member_id=${req.memberId} ORDER BY earned_at,id`);
   const prefs=await tx.execute(sql`SELECT selected_theme AS "selectedTheme" FROM member_card_preferences WHERE tenant_id=${req.tenantId!} AND member_id=${req.memberId}`);
   return {cards:cards.rows,selectedTheme:(prefs.rows[0] as {selectedTheme:string}|undefined)?.selectedTheme??null};
  });
  res.json(result);
 } catch(e){next(e);}
});
router.post('/me/card-unlocks/select',requireMember,async(req:AuthenticatedMemberRequest,res,next)=>{
 const theme=req.body?.themeId;
 if(typeof theme!=='string'||theme.length>40){res.status(400).json({message:'Choose a card finish.'});return;}
 try {
  const result=await db.execute(sql`
   INSERT INTO member_card_preferences(tenant_id,member_id,selected_theme)
   SELECT ${req.tenantId!}::uuid,${req.memberId}::uuid,${theme}
   WHERE ${included.has(theme)} OR EXISTS(SELECT 1 FROM member_card_unlocks WHERE tenant_id=${req.tenantId!} AND member_id=${req.memberId} AND theme_id=${theme})
   ON CONFLICT(tenant_id,member_id) DO UPDATE SET selected_theme=EXCLUDED.selected_theme,updated_at=now()
   RETURNING selected_theme AS "selectedTheme"
  `);
  if(!result.rows.length){res.status(403).json({message:'Earn this card before applying it.'});return;}
  res.json(result.rows[0]);
 }catch(e){next(e);}
});
router.post('/me/card-unlocks/:id/reveal',requireMember,async(req:AuthenticatedMemberRequest,res,next)=>{
 if(!uuid.test(String(req.params.id))){res.status(400).json({message:'Choose an earned card.'});return;}
 try{
  const result=await db.execute(sql`UPDATE member_card_unlocks SET revealed_at=COALESCE(revealed_at,now()) WHERE id=${req.params.id} AND tenant_id=${req.tenantId!} AND member_id=${req.memberId} RETURNING id,revealed_at AS "revealedAt"`);
  if(!result.rows.length){res.status(404).json({message:'Earned card not found.'});return;}
  res.json(result.rows[0]);
 }catch(e){next(e);}
});
// Explicit owner action only. Samples are labeled, idempotent, and cannot be
// RSVP'd or punched. They do not send announcements.
router.post('/admin/events/samples',requireStaff('owner'),async(req:TenantRequest,res,next)=>{
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[req.tenantId+':sample-events']);
  // The sample events are part of the Hammer content pack.
  if((await clubPreset(req.tenantId,client))!==HAMMER_PRESET){await client.query('ROLLBACK');res.status(403).json({message:'There are no sample events for this business yet.'});return;}
  const samples=[
   {title:'[Sample] Neighborhood Pop-up',description:'Burgers, familiar faces, and a good excuse to get together. Sample event for app preview; not an announced gathering.',photo:'classic',days:7},
   {title:'[Sample] Mug Club Social',description:'A little time with your fellow regulars. Sample event for app preview; dates and details are placeholders.',photo:'beer',days:14},
   {title:'[Sample] Burger of the Month Night',description:'A first look at the next special. Sample event for app preview; no reward or reservation is issued.',photo:'spicy',days:21}
  ];
  let created=0;
  for(const sample of samples){
   const existing=await client.query('SELECT id FROM events WHERE tenant_id=$1 AND title=$2',[req.tenantId,sample.title]);
   if(existing.rowCount){await client.query('UPDATE events SET hero_image_url=$1 WHERE tenant_id=$2 AND id=$3 AND hero_image_url=$4',['https://tenvo.app/api/public/event-samples/'+sample.photo+'.jpg',req.tenantId,existing.rows[0].id,'https://tenvo.app/assets/'+sample.photo+'.jpg']);continue;}
   const start=new Date();start.setUTCDate(start.getUTCDate()+sample.days);start.setUTCHours(23,0,0,0);
   const end=new Date(+start+3*60*60*1000);
   const row=(await client.query('INSERT INTO events(tenant_id,title,description,start_at,end_at,hero_image_url,featured) VALUES($1,$2,$3,$4,$5,$6,true) RETURNING id',[req.tenantId,sample.title,sample.description,start,end,'https://tenvo.app/api/public/event-samples/'+sample.photo+'.jpg'])).rows[0];
   await client.query("INSERT INTO event_details(event_id,tenant_id,timezone,status) VALUES($1,$2,'America/Los_Angeles','published')",[row.id,req.tenantId]);
   created++;
  }
  await client.query('COMMIT');res.json({created});
 }catch(e){await client.query('ROLLBACK');next(e)}finally{client.release()}
});
export default router;
