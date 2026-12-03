import {pool,type PoolClient} from "@workspace/db";
import {z} from "zod";
import {audit,authorize,fail,memberOf,owner,text,transaction,uuid,type Actor} from "./core";

export const offerConfig=z.object({
  planIds:z.array(uuid).max(30),startsAt:z.string().datetime({offset:true}),endsAt:z.string().datetime({offset:true}),
  timezone:z.string().refine(v=>{try{new Intl.DateTimeFormat("en",{timeZone:v});return true}catch{return false}},"Valid timezone required"),
  period:z.enum(["day","week","month"]),resetHour:z.number().int().min(0).max(23).default(0),
  networkCap:z.number().int().min(1).max(1000),locationCap:z.number().int().min(1).max(1000),
}).strict().refine(v=>Date.parse(v.startsAt)<Date.parse(v.endsAt),"End must follow start");
export const offerInput=z.object({id:uuid.optional(),name:text(),config:offerConfig,status:z.enum(["draft","test"]).default("draft")}).strict();

export function periodKey(now:Date,config:z.infer<typeof offerConfig>){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:config.timezone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hourCycle:"h23"}).formatToParts(now);
  const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));
  const d=new Date(Date.UTC(Number(p.year),Number(p.month)-1,Number(p.day)));
  if(Number(p.hour)<config.resetHour)d.setUTCDate(d.getUTCDate()-1);
  if(config.period==="week")d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));
  if(config.period==="month")d.setUTCDate(1);
  return d.toISOString().slice(0,10);
}
export async function enrollPartner(a:Actor,barId:string,enrolled:boolean){
  await authorize(a.tenantId,"offers");owner(a);uuid.parse(barId);
  return transaction(async c=>{
    if(!(await c.query("SELECT 1 FROM cbt_bars WHERE tenant_id=$1 AND id=$2",[a.tenantId,barId])).rowCount)fail(404,"Bar not found");
    await c.query("INSERT INTO cbt_partners(tenant_id,bar_id,enrolled) VALUES($1,$2,$3) ON CONFLICT(tenant_id,bar_id) DO UPDATE SET enrolled=$3",[a.tenantId,barId,enrolled]);
    await audit(c,a,"partner.enrollment",barId,{enrolled});return {barId,enrolled};
  });
}
export async function saveLocation(a:Actor,input:unknown){
  await authorize(a.tenantId,"offers");owner(a);const v=z.object({barId:uuid,name:text()}).strict().parse(input);
  return transaction(async c=>{
    if(!(await c.query("SELECT 1 FROM cbt_partners WHERE tenant_id=$1 AND bar_id=$2 AND enrolled",[a.tenantId,v.barId])).rowCount)fail(400,"Enroll the partner first");
    const row=(await c.query("INSERT INTO cbt_locations(tenant_id,bar_id,name) VALUES($1,$2,$3) RETURNING *",[a.tenantId,v.barId,v.name])).rows[0];
    await audit(c,a,"partner.location_created",row.id);return row;
  });
}
export async function assignStaff(a:Actor,input:unknown){
  await authorize(a.tenantId,"offers");owner(a);const v=z.object({staffId:uuid,locationId:uuid,assigned:z.boolean()}).strict().parse(input);
  return transaction(async c=>{
    if(!(await c.query("SELECT 1 FROM staff_users WHERE tenant_id=$1 AND id=$2 AND active",[a.tenantId,v.staffId])).rowCount)fail(404,"Staff not found");
    if(!(await c.query("SELECT 1 FROM cbt_locations WHERE tenant_id=$1 AND id=$2",[a.tenantId,v.locationId])).rowCount)fail(404,"Location not found");
    if(v.assigned)await c.query("INSERT INTO cbt_assignments VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[a.tenantId,v.staffId,v.locationId]);
    else await c.query("DELETE FROM cbt_assignments WHERE tenant_id=$1 AND staff_id=$2 AND location_id=$3",[a.tenantId,v.staffId,v.locationId]);
    await audit(c,a,"staff.location_assignment",v.staffId,v);return v;
  });
}
export async function saveOffer(a:Actor,input:unknown){
  await authorize(a.tenantId,"offers");owner(a);const v=offerInput.parse(input);
  return transaction(async c=>{
    for(const id of v.config.planIds)if(!(await c.query("SELECT 1 FROM plans WHERE tenant_id=$1 AND id=$2",[a.tenantId,id])).rowCount)fail(400,"Plan must belong to this business");
    if(v.id){
      await c.query("SELECT id FROM cbt_offers WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[a.tenantId,v.id]);
      if((await c.query("SELECT 1 FROM cbt_redemptions WHERE tenant_id=$1 AND offer_id=$2 LIMIT 1",[a.tenantId,v.id])).rowCount)fail(409,"Redeemed test offers are immutable; create a new draft");
    }
    const row=v.id?(await c.query("UPDATE cbt_offers SET name=$3,config=$4,status=$5,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING *",[a.tenantId,v.id,v.name,JSON.stringify(v.config),v.status])).rows[0]:
      (await c.query("INSERT INTO cbt_offers(tenant_id,name,config,status) VALUES($1,$2,$3,$4) RETURNING *",[a.tenantId,v.name,JSON.stringify(v.config),v.status])).rows[0];
    if(!row)fail(404,"Offer not found");await audit(c,a,"offer.saved",row.id,{status:v.status});return row;
  });
}
async function checkLocation(c:PoolClient,a:Actor,id:string){
  if(a.role==="member")fail(403,"Staff confirmation required");
  const row=await c.query(`SELECT l.id FROM cbt_locations l JOIN cbt_partners p ON p.tenant_id=l.tenant_id AND p.bar_id=l.bar_id
    WHERE l.tenant_id=$1 AND l.id=$2 AND l.active AND p.enrolled FOR SHARE OF l,p`,[a.tenantId,id]);
  if(!row.rowCount)fail(404,"Partner location not found");
  if(a.role!=="owner"&&!(await c.query("SELECT 1 FROM cbt_assignments WHERE tenant_id=$1 AND staff_id=$2 AND location_id=$3 FOR SHARE",[a.tenantId,a.id,id])).rowCount)fail(403,"Staff is not assigned to this location");
}
export async function redeemOffer(a:Actor,input:unknown,clock?:Date){
  await authorize(a.tenantId,"offers");
  const v=z.object({offerId:uuid,memberId:uuid,locationId:uuid,requestKey:uuid,confirmed:z.literal(true)}).strict().parse(input);
  return transaction(async c=>{
    await checkLocation(c,a,v.locationId);await memberOf(c,a.tenantId,v.memberId);
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[a.tenantId+":redemption:"+v.requestKey]);
    // Offer lock serializes caps, edits and concurrent retries; uniqueness protects the retry receipt.
    const row=(await c.query("SELECT * FROM cbt_offers WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[a.tenantId,v.offerId])).rows[0];
    if(!row)fail(404,"Offer not found");
    const prior=(await c.query("SELECT * FROM cbt_redemptions WHERE tenant_id=$1 AND request_key=$2",[a.tenantId,v.requestKey])).rows[0];
    if(prior){
      if(prior.offer_id!==v.offerId||prior.member_id!==v.memberId||prior.location_id!==v.locationId||prior.staff_id!==a.id)fail(409,"Retry key already used for another confirmation");
      return {id:prior.id,balance:prior.balance,replayed:true,synthetic:true};
    }
    const now=clock??(await c.query("SELECT clock_timestamp() AS now")).rows[0].now as Date;
    const config=offerConfig.parse(row.config);
    if(row.status!=="test")fail(409,"Draft offers cannot be redeemed; no live offers supported");
    if(now.getTime()<Date.parse(config.startsAt)||now.getTime()>=Date.parse(config.endsAt))fail(409,"Offer is outside its validity dates");
    const eligible=await c.query(`SELECT 1 FROM memberships WHERE tenant_id=$1 AND member_id=$2 AND status='active'
      AND current_period_start<=$3 AND current_period_end>$3 AND (cardinality($4::uuid[])=0 OR plan_id=ANY($4::uuid[])) FOR SHARE`,
      [a.tenantId,v.memberId,now,config.planIds]);
    if(!eligible.rowCount)fail(403,"Active eligible membership required");
    const period=periodKey(now,config);
    const counts=(await c.query("SELECT count(*)::int AS network,count(*) FILTER(WHERE location_id=$4)::int AS local FROM cbt_redemptions WHERE tenant_id=$1 AND offer_id=$2 AND member_id=$3 AND period_key=$5",
      [a.tenantId,v.offerId,v.memberId,v.locationId,period])).rows[0];
    if(counts.network>=config.networkCap||counts.local>=config.locationCap)fail(409,"Period allowance exhausted");
    const balance={networkRemaining:config.networkCap-counts.network-1,locationRemaining:config.locationCap-counts.local-1,periodKey:period,timezone:config.timezone,period:config.period,resetHour:config.resetHour};
    const r=(await c.query(`INSERT INTO cbt_redemptions(tenant_id,offer_id,member_id,location_id,staff_id,request_key,period_key,redeemed_at,balance)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[a.tenantId,v.offerId,v.memberId,v.locationId,a.id,v.requestKey,period,now,JSON.stringify(balance)])).rows[0];
    await audit(c,a,"offer.redeemed",r.id,{offerId:v.offerId,locationId:v.locationId,period});
    return {id:r.id,balance,replayed:false,synthetic:true};
  });
}
