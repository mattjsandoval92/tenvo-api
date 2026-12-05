import cardUnlocksRouter,{ensureCardUnlocks} from './card-unlocks';
import {Router} from 'express';
import {pool} from '@workspace/db';
import {requireMember,requireStaff,type AuthenticatedMemberRequest} from '../middlewares/auth';
import type {TenantRequest} from '../server/request-context';
import {canonicalZone,eventInstant,monthWindow} from './calendar';
import {activeClub,loadTenantModules,planMatches} from '../server/tenant-modules';
export const launchFeaturesRouter=Router();
launchFeaturesRouter.use(cardUnlocksRouter);
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
export async function ensureLaunchFeatures(){await pool.query(`
 CREATE TABLE IF NOT EXISTS event_details(event_id uuid PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,timezone text NOT NULL DEFAULT 'UTC',status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','canceled')),rsvp_capacity integer CHECK(rsvp_capacity>0));
 CREATE TABLE IF NOT EXISTS event_rsvps(event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(event_id,member_id));
 CREATE TABLE IF NOT EXISTS member_benefit_redemptions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,benefit_key text NOT NULL,period_key text NOT NULL,redeemed_at timestamptz NOT NULL DEFAULT now(),staff_user_id uuid REFERENCES staff_users(id),idempotency_key uuid NOT NULL,UNIQUE(tenant_id,member_id,benefit_key,period_key),UNIQUE(tenant_id,member_id,idempotency_key));
 `);await ensureCardUnlocks();}
const eventSelect=`SELECT e.id,e.tenant_id AS "tenantId",e.location_id AS "locationId",e.title,e.description,e.start_at AS "startAt",e.end_at AS "endAt",e.hero_image_url AS "heroImageUrl",e.featured,e.created_at AS "createdAt",e.updated_at AS "updatedAt",COALESCE(d.timezone,'UTC') AS timezone,COALESCE(d.status,'published') AS status,d.rsvp_capacity AS "rsvpCapacity" FROM events e LEFT JOIN event_details d ON d.event_id=e.id AND d.tenant_id=e.tenant_id`;
launchFeaturesRouter.get('/admin/events',requireStaff('manager'),async(req:TenantRequest,res,next)=>{try{res.json({events:(await pool.query(eventSelect+' WHERE e.tenant_id=$1 ORDER BY e.start_at',[req.tenantId])).rows});}catch(e){next(e)}});
async function saveEvent(req:TenantRequest,res:any,next:any){const client=await pool.connect();try{
 const edit=req.method==='PATCH';const id=req.params.id;if(edit&&!uuid(id))throw Error('Invalid event identifier.');
 await client.query('BEGIN');
 const previous=edit?(await client.query(eventSelect+' WHERE e.id=$1 AND e.tenant_id=$2 FOR UPDATE OF e',[id,req.tenantId])).rows[0]:null;
 if(edit&&!previous){await client.query('ROLLBACK');res.status(404).json({message:'Event not found.'});return;}
 const b={...previous,...req.body};const timezone=canonicalZone(b.timezone||previous?.timezone||'America/Los_Angeles');
 const startAt=req.body.startAt===undefined&&previous?new Date(previous.startAt):eventInstant(b.startAt,timezone);
 const endAt=req.body.endAt===undefined&&previous?new Date(previous.endAt):eventInstant(b.endAt,timezone);
 if(endAt<=startAt)throw Error('End time must be after the start time.');
 if(typeof b.title!=='string'||!b.title.trim()||b.title.length>200)throw Error('Enter an event title of 1–200 characters.');
 const status=b.status||'draft';if(!['draft','published','canceled'].includes(status))throw Error('Choose a valid visibility.');
 const capacity=b.rsvpCapacity??null;if(capacity!==null&&(!Number.isInteger(capacity)||capacity<1))throw Error('Capacity must be a positive whole number.');
 if(b.description!=null&&(typeof b.description!=='string'||b.description.length>10000))throw Error('Description is too long.');
 if(b.heroImageUrl){try{const u=new URL(b.heroImageUrl);if(u.protocol!=='https:')throw Error();}catch{throw Error('Use an HTTPS image URL.');}}
 if(b.locationId&&(!uuid(b.locationId)||!(await client.query('SELECT id FROM locations WHERE id=$1 AND tenant_id=$2',[b.locationId,req.tenantId])).rowCount))throw Error('Choose a location in this workspace.');
 const values=[b.title.trim(),b.description||null,startAt,endAt,b.locationId||null,b.heroImageUrl||null,req.tenantId];
 const row=edit?(await client.query('UPDATE events SET title=$1,description=$2,start_at=$3,end_at=$4,location_id=$5,hero_image_url=$6,updated_at=now() WHERE tenant_id=$7 AND id=$8 RETURNING id',[...values,id])).rows[0]:(await client.query('INSERT INTO events(title,description,start_at,end_at,location_id,hero_image_url,tenant_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',values)).rows[0];
 await client.query('INSERT INTO event_details(event_id,tenant_id,timezone,status,rsvp_capacity) VALUES($1,$2,$3,$4,$5) ON CONFLICT(event_id) DO UPDATE SET timezone=EXCLUDED.timezone,status=EXCLUDED.status,rsvp_capacity=EXCLUDED.rsvp_capacity',[row.id,req.tenantId,timezone,status,capacity]);
 const event=(await client.query(eventSelect+' WHERE e.id=$1 AND e.tenant_id=$2',[row.id,req.tenantId])).rows[0];await client.query('COMMIT');res.status(edit?200:201).json({event});
 }catch(e){await client.query('ROLLBACK');if(e instanceof Error&&!('code' in e))res.status(400).json({error:'INVALID_EVENT',message:e.message});else next(e);}finally{client.release();}}
// Who is coming: every member with an RSVP for this event. A row exists only while they are attending.
launchFeaturesRouter.get('/admin/events/:id/rsvps',requireStaff('manager'),async(req:TenantRequest,res,next)=>{
 if(!uuid(req.params.id)){res.status(404).json({message:'Event not found.'});return;}
 try{
  const event=(await pool.query(eventSelect+' WHERE e.id=$1 AND e.tenant_id=$2',[req.params.id,req.tenantId])).rows[0];
  if(!event){res.status(404).json({message:'Event not found.'});return;}
  const rows=(await pool.query(`SELECT r.member_id AS "memberId", m.name, COALESCE(m.email, m.contact_email) AS email, m.phone, 'going' AS status, r.created_at AS "createdAt"
   FROM event_rsvps r JOIN members m ON m.id=r.member_id AND m.tenant_id=r.tenant_id
   WHERE r.event_id=$1 AND r.tenant_id=$2 ORDER BY r.created_at`,[req.params.id,req.tenantId])).rows;
  res.json({rsvps:rows,counts:{going:rows.length,capacity:event.rsvpCapacity??null}});
 }catch(e){next(e)}
});
launchFeaturesRouter.post('/admin/events',requireStaff('manager'),saveEvent);
launchFeaturesRouter.patch('/admin/events/:id',requireStaff('manager'),saveEvent);
// Availability is calculated from the server clock: no cron or device clock can grant extra uses.
// Benefits come from the business's club module settings (features.modules.club.benefits).
export async function benefits(client:any,tenantId:string,memberId:string){
 const loaded=await loadTenantModules(tenantId,client);const configured=loaded?activeClub(loaded.modules).benefits:[];if(!configured.length)return [];
 const w=monthWindow();const membership=(await client.query(`SELECT p.name FROM memberships m JOIN plans p ON p.id=m.plan_id AND p.tenant_id=m.tenant_id WHERE m.tenant_id=$1 AND m.member_id=$2 AND m.status='active' AND m.current_period_start<=now() AND m.current_period_end>now() ORDER BY m.current_period_end DESC`,[tenantId,memberId])).rows;
 const prefs=(await client.query('SELECT birthday_burger,marketing_sms,marketing_email,email,EXTRACT(MONTH FROM birthday)::integer AS month FROM member_signup_preferences WHERE tenant_id=$1 AND member_id=$2',[tenantId,memberId])).rows[0];
 const birthdayEligible=!!(prefs?.birthday_burger&&prefs.marketing_sms&&prefs.marketing_email&&prefs.email&&prefs.month===w.month);
 const eligible=configured.filter(b=>b.kind==='birthday'?birthdayEligible:membership.some((m:any)=>planMatches(m.name,b.plans))).map(b=>({key:b.key,title:b.title,description:b.description}));
 const redeemed=(await client.query('SELECT benefit_key,redeemed_at FROM member_benefit_redemptions WHERE tenant_id=$1 AND member_id=$2 AND period_key=$3',[tenantId,memberId,w.key])).rows;
 return eligible.map(b=>({...b,periodKey:w.key,expiresAt:w.end.toISOString(),redeemedAt:redeemed.find((r:any)=>r.benefit_key===b.key)?.redeemed_at||null}));
}
launchFeaturesRouter.get('/me/club-benefits',requireMember,async(req:AuthenticatedMemberRequest,res,next)=>{try{res.json({benefits:await benefits(pool,req.tenantId!,req.memberId)});}catch(e){next(e)}});
launchFeaturesRouter.get('/staff/club/benefits/:memberId',requireStaff(),async(req:TenantRequest,res,next)=>{try{if(!uuid(req.params.memberId)){res.status(400).json({message:'Invalid member.'});return;}res.json({benefits:await benefits(pool,req.tenantId!,String(req.params.memberId))});}catch(e){next(e)}});
async function redeemBenefit(req:any,res:any,next:any){const b=req.body||{};const memberId=req.memberId||b.memberId;if(!uuid(memberId)||!uuid(b.idempotencyKey)||typeof b.benefitKey!=='string'||!/^[a-z0-9_]{1,60}$/.test(b.benefitKey)||b.staffPresent!==true||typeof b.periodKey!=='string'){res.status(400).json({message:'Confirm staff is present and choose a current benefit.'});return;}
 const c=await pool.connect();try{await c.query('BEGIN');const member=await c.query('SELECT id FROM members WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[memberId,req.tenantId]);if(!member.rowCount){await c.query('ROLLBACK');res.status(404).json({message:'Member not found.'});return;}
 const prior=(await c.query('SELECT * FROM member_benefit_redemptions WHERE tenant_id=$1 AND member_id=$2 AND idempotency_key=$3',[req.tenantId,memberId,b.idempotencyKey])).rows[0];
 if(prior){await c.query('COMMIT');if(prior.benefit_key!==b.benefitKey||prior.period_key!==b.periodKey){res.status(409).json({message:'This request was already used for another benefit.'});return;}res.json({redeemed:true,redeemedAt:prior.redeemed_at});return;}
 const available=(await benefits(c,req.tenantId,memberId)).find(x=>x.key===b.benefitKey&&x.periodKey===b.periodKey);
 if(!available||available.redeemedAt){await c.query('ROLLBACK');res.status(409).json({message:available?.redeemedAt?'This benefit has already been redeemed.':'This benefit is not currently available.'});return;}
 const row=(await c.query('INSERT INTO member_benefit_redemptions(tenant_id,member_id,benefit_key,period_key,idempotency_key,staff_user_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING redeemed_at',[req.tenantId,memberId,b.benefitKey,b.periodKey,b.idempotencyKey,req.principal?.staffUserId||null])).rows[0];await c.query('COMMIT');res.json({redeemed:true,redeemedAt:row.redeemed_at});
 }catch(e){await c.query('ROLLBACK');next(e);}finally{c.release();}}
launchFeaturesRouter.post('/me/club-benefits/redeem',requireMember,redeemBenefit);
launchFeaturesRouter.post('/staff/club/benefits/redeem',requireStaff(),redeemBenefit);

launchFeaturesRouter.get('/staff/club/events',requireStaff(),async(req:TenantRequest,res,next)=>{try{res.json({events:(await pool.query(eventSelect+" WHERE e.tenant_id=$1 AND COALESCE(d.status,'published')='published' ORDER BY e.start_at",[req.tenantId])).rows});}catch(e){next(e)}});
launchFeaturesRouter.get('/me/club-events',requireMember,async(req:AuthenticatedMemberRequest,res,next)=>{try{const events=(await pool.query(eventSelect+" WHERE e.tenant_id=$1 AND COALESCE(d.status,'published')='published' AND e.end_at>now() ORDER BY e.start_at",[req.tenantId])).rows;const joined=(await pool.query('SELECT event_id FROM event_rsvps WHERE tenant_id=$1 AND member_id=$2',[req.tenantId,req.memberId])).rows;res.json({events:events.map(e=>({...e,attending:joined.some(r=>r.event_id===e.id)}))});}catch(e){next(e)}});
launchFeaturesRouter.post('/me/club-events/:id/rsvp',requireMember,async(req:AuthenticatedMemberRequest,res,next)=>{if(!uuid(req.params.id)||typeof req.body?.attending!=='boolean'){res.status(400).json({message:'Choose an event and RSVP status.'});return;}const c=await pool.connect();try{await c.query('BEGIN');const e=(await c.query(eventSelect+' WHERE e.id=$1 AND e.tenant_id=$2 FOR UPDATE OF e',[req.params.id,req.tenantId])).rows[0];if(!e||e.title.startsWith('[Sample]')||e.status!=='published'||new Date(e.endAt)<=new Date()){await c.query('ROLLBACK');res.status(409).json({message:'This event is no longer accepting RSVPs.'});return;}if(req.body.attending){const prior=(await c.query('SELECT 1 FROM event_rsvps WHERE event_id=$1 AND member_id=$2',[e.id,req.memberId])).rowCount;const count=+(await c.query('SELECT count(*) FROM event_rsvps WHERE event_id=$1',[e.id])).rows[0].count;if(!prior&&e.rsvpCapacity&&count>=e.rsvpCapacity){await c.query('ROLLBACK');res.status(409).json({message:'This event is full.'});return;}await c.query('INSERT INTO event_rsvps(event_id,tenant_id,member_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[e.id,req.tenantId,req.memberId]);}else await c.query('DELETE FROM event_rsvps WHERE event_id=$1 AND tenant_id=$2 AND member_id=$3',[e.id,req.tenantId,req.memberId]);await c.query('COMMIT');res.json({attending:req.body.attending});}catch(e){await c.query('ROLLBACK');next(e);}finally{c.release()}});

// Legacy check-in handler follows this router. Never let a hidden/canceled event be punched by supplying its ID directly.
launchFeaturesRouter.post('/staff/club/check-ins',requireStaff(),async(req:TenantRequest,res,next)=>{try{if(!uuid(req.body?.eventId)){res.status(400).json({message:'Choose a valid event.'});return;}const event=(await pool.query(eventSelect+' WHERE e.id=$1 AND e.tenant_id=$2',[req.body.eventId,req.tenantId])).rows[0];if(!event||event.title.startsWith('[Sample]')||event.status!=='published'){res.status(409).json({message:'This event is not available for check-in.'});return;}next();}catch(e){next(e)}});
