import {Router,type IRouter,type Response} from "express";
import {z} from "zod";
import {pool} from "@workspace/db";
import {requireStaff} from "../middlewares/auth";
import type {TenantRequest} from "../server/request-context";
import {beginSquare,completeSquare,consumeSquareState,disconnectSquare,refreshSquare,selectSquareLocations,squareState} from "../server/square/connections";
import {configuration,environmentSchema,SquareError,type SquareEnvironment} from "../server/square/provider";
import {readSquareLoyaltyDashboard} from "../server/square/loyalty";
import {normalizeMemberPhone} from "../server/member-auth";
import {addPilotTester,PilotError,pilotState,removePilotTester,setPilotEnabled} from "../server/square/pilot";
import {phoneDigest} from "../server/square/enrollment";
import {
  createSquareLoyaltyChannelToken,
  streamSquareLoyaltyUpdates,
  readSquareLoyaltyChannelToken,
} from "../server/square/webhooks";

const router:IRouter=Router();
const base="/admin/integrations/square/:environment";
router.use(base,requireStaff("owner"),(req:TenantRequest,res,next)=>{
  res.setHeader("Cache-Control","no-store");res.setHeader("Referrer-Policy","no-referrer");
  if(!environmentSchema.safeParse(req.params.environment).success){res.status(404).json({error:"NOT_FOUND"});return;}
  if(req.method!=="GET"){
    try{if(req.get("Origin")!==new URL(configuration(req.params.environment as SquareEnvironment).dashboard).origin)throw Error();}
    catch{res.status(403).json({error:"ORIGIN_REJECTED",message:"Open the configured owner dashboard before changing Square connections."});return;}
  }
  next();
});
const env=(req:TenantRequest)=>environmentSchema.parse(req.params.environment);
function failure(req:TenantRequest,res:Response,e:unknown){
  const reason=e instanceof SquareError?e.reason:"storage";
  req.log.warn({operation:"square_connection",tenantId:req.tenantId,environment:req.params.environment,reason,category:e instanceof SquareError?e.category:null},"Square connection operation did not complete");
  if(reason==="rate_limited"){
    const retryAfterSeconds=(e as SquareError).retryAfterSeconds??30;
    res.setHeader("Retry-After",String(retryAfterSeconds));
    res.status(503).json({error:"SQUARE_RATE_LIMITED",reason,retryAfterSeconds,message:`Square is limiting requests right now. Try again in about ${retryAfterSeconds} seconds.`});
    return;
  }
  const status=reason==="setup_needed"||reason==="storage"?503:reason==="provider"?502:reason==="permissions"?403:
    reason==="not_found"?404:reason==="authorization"||reason==="conflict"||
    reason==="ambiguous_customer"||reason==="program_unavailable"?409:400;
  const message=reason==="setup_needed"?"Square application setup is incomplete. Ask the Tenvo administrator to complete configuration.":
    reason==="conflict"?"The connection changed. Refresh this page before trying again.":
    reason==="authorization"?"Square access needs a status refresh or seller reconnection.":
    reason==="permissions"?"Square is missing a required read permission. Refresh the connection status or reconnect Square.":
    reason==="invalid_selection"?"The selected location is not active in this Square Loyalty program. Review the Square location selection.":
    reason==="not_found"?"No Square Loyalty account matched that phone number.":
    reason==="ambiguous_customer"?"More than one Square Loyalty account matched that phone. Confirm the customer's number in Square.":
    reason==="program_unavailable"?"The connected seller has no readable Square Loyalty program.":
    "Square could not complete this read. Refresh and try again.";
  res.status(status).json({error:`SQUARE_${reason.toUpperCase()}`,reason,message});
}
router.get(base,async(req:TenantRequest,res)=>{try{res.json(await squareState(req.tenantId!,env(req)));}catch(e){failure(req,res,e);}});
router.post(base+"/connect",async(req:TenantRequest,res)=>{
  try{res.json({authorizationUrl:await beginSquare(req.tenantId!,req.session.staffUserId!,req.sessionID,env(req))});}
  catch(e){failure(req,res,e);}
});
router.get(base+"/callback",async(req:TenantRequest,res)=>{
  const environment=env(req),c=configuration(environment);
  // No redirect target is accepted from the browser, including error callbacks.
  try{
    if(c.missing.length)throw new SquareError("setup_needed");
    if(typeof req.query.state!=="string")throw new SquareError("invalid_state");
    const generation=await consumeSquareState(req.tenantId!,req.session.staffUserId!,req.sessionID,environment,req.query.state);
    let outcome="denied";
    if(!req.query.error){
      if(typeof req.query.code!=="string"||!req.query.code||req.query.code.length>4096)throw new SquareError("authorization");
      await completeSquare(req.tenantId!,req.session.staffUserId!,environment,generation,req.query.code);outcome="connected";
    }else if(req.query.error!=="access_denied")outcome="failed";
    req.log.info({operation:"square_callback",tenantId:req.tenantId,environment,outcome},"Square authorization returned");
    const target=new URL(c.dashboard);target.search=new URLSearchParams({panel:"square",square:outcome,square_env:environment}).toString();res.redirect(303,target.toString());
  }catch(e){
    if(e instanceof SquareError&&e.reason==="invalid_state"){
      // An invalid state is not an authenticated flow: never redirect based on it.
      res.status(400).json({error:"SQUARE_STATE_INVALID",message:"Authorization expired, was replaced or already used, or belongs to another owner session. Return to the Square dashboard panel and reconnect."});return;
    }
    if(!c.missing.length){
      req.log.warn({operation:"square_callback",tenantId:req.tenantId,environment,reason:e instanceof SquareError?e.reason:"storage"},"Square callback failed");
      const target=new URL(c.dashboard);target.search=new URLSearchParams({panel:"square",square:"failed",square_env:environment}).toString();res.redirect(303,target.toString());
    }else failure(req,res,e);
  }
});
router.post(base+"/refresh",async(req:TenantRequest,res)=>{try{res.json(await refreshSquare(req.tenantId!,env(req)));}catch(e){failure(req,res,e);}});
router.post(base+"/loyalty/member-search",async(req:TenantRequest,res)=>{
  const body=z.object({query:z.string().trim().min(2).max(120)}).strict().safeParse(req.body);
  if(!body.success){
    res.status(400).json({error:"INVALID_MEMBER_SEARCH",message:"Enter a phone number, full email address, or at least two characters of a member name."});
    return;
  }
  const query=body.data.query;
  let rows;
  if(query.includes("@")){
    rows=(await pool.query(
      `SELECT m.id,m.name,m.email,m.phone,(m.phone_verified_at IS NOT NULL) AS "phoneVerified",
              m.status,m.member_since AS "memberSince",
              membership.plan_name AS tier,membership.membership_status AS "membershipStatus",
              membership.current_period_end AS "membershipPeriodEnd"
         FROM members m
         LEFT JOIN LATERAL (
           SELECT p.name AS plan_name,ms.status AS membership_status,ms.current_period_end
             FROM memberships ms JOIN plans p ON p.id=ms.plan_id AND p.tenant_id=ms.tenant_id
            WHERE ms.tenant_id=m.tenant_id AND ms.member_id=m.id
            ORDER BY (ms.status='active') DESC,ms.current_period_end DESC
            LIMIT 1
         ) membership ON true
        WHERE m.tenant_id=$1 AND lower(COALESCE(m.email,''))=lower($2)
        ORDER BY m.name,m.id LIMIT 21`,
      [req.tenantId!,query],
    )).rows;
  }else if(/^[+\d\s().-]+$/.test(query)){
    const phone=normalizeMemberPhone(query);
    if(!phone){
      res.status(400).json({error:"INVALID_MEMBER_SEARCH",message:"Enter a complete North American phone number, full email address, or member name."});
      return;
    }
    rows=(await pool.query(
      `SELECT m.id,m.name,m.email,m.phone,(m.phone_verified_at IS NOT NULL) AS "phoneVerified",
              m.status,m.member_since AS "memberSince",
              membership.plan_name AS tier,membership.membership_status AS "membershipStatus",
              membership.current_period_end AS "membershipPeriodEnd"
         FROM members m
         LEFT JOIN LATERAL (
           SELECT p.name AS plan_name,ms.status AS membership_status,ms.current_period_end
             FROM memberships ms JOIN plans p ON p.id=ms.plan_id AND p.tenant_id=ms.tenant_id
            WHERE ms.tenant_id=m.tenant_id AND ms.member_id=m.id
            ORDER BY (ms.status='active') DESC,ms.current_period_end DESC
            LIMIT 1
         ) membership ON true
        WHERE m.tenant_id=$1
          AND regexp_replace(COALESCE(m.phone,''),'[^0-9]','','g')=regexp_replace($2,'[^0-9]','','g')
        ORDER BY m.name,m.id LIMIT 21`,
      [req.tenantId!,phone],
    )).rows;
  }else{
    rows=(await pool.query(
      `SELECT m.id,m.name,m.email,m.phone,(m.phone_verified_at IS NOT NULL) AS "phoneVerified",
              m.status,m.member_since AS "memberSince",
              membership.plan_name AS tier,membership.membership_status AS "membershipStatus",
              membership.current_period_end AS "membershipPeriodEnd"
         FROM members m
         LEFT JOIN LATERAL (
           SELECT p.name AS plan_name,ms.status AS membership_status,ms.current_period_end
             FROM memberships ms JOIN plans p ON p.id=ms.plan_id AND p.tenant_id=ms.tenant_id
            WHERE ms.tenant_id=m.tenant_id AND ms.member_id=m.id
            ORDER BY (ms.status='active') DESC,ms.current_period_end DESC
            LIMIT 1
         ) membership ON true
        WHERE m.tenant_id=$1 AND strpos(lower(m.name),lower($2))>0
        ORDER BY m.name,m.id LIMIT 21`,
      [req.tenantId!,query],
    )).rows;
  }
  const truncated=rows.length>20;
  res.json({
    results:rows.slice(0,20).map((row)=>({
      id:row.id,name:row.name,email:row.email,phone:row.phone,phoneVerified:row.phoneVerified,
      status:row.status,memberSince:row.memberSince,
      membership:row.tier?{
        tier:row.tier,status:row.membershipStatus,currentPeriodEnd:row.membershipPeriodEnd,
      }:null,
    })),
    truncated,
  });
});
router.post(base+"/loyalty/lookup",async(req:TenantRequest,res)=>{
  const body=z.object({memberId:z.string().uuid()}).strict().safeParse(req.body);
  if(!body.success){res.status(400).json({error:"INVALID_MEMBER",message:"Select a Tenvo member before reading Square loyalty."});return;}
  const member=(await pool.query<{phone:string|null;phoneVerified:boolean}>(
    `SELECT phone,(phone_verified_at IS NOT NULL) AS "phoneVerified"
       FROM members WHERE id=$1 AND tenant_id=$2 LIMIT 1`,
    [body.data.memberId,req.tenantId!],
  )).rows[0];
  if(!member){res.status(404).json({error:"MEMBER_NOT_FOUND",message:"This member is not available in the current restaurant workspace."});return;}
  const phone=member.phoneVerified?normalizeMemberPhone(member.phone??""):null;
  if(!phone){res.status(409).json({error:"VERIFIED_PHONE_REQUIRED",message:"Verify this member's North American phone number before reading Square loyalty."});return;}
  try{
    const environment=env(req),tenantId=req.tenantId!,ownerId=req.session.staffUserId!;
    const result=await readSquareLoyaltyDashboard(tenantId,environment,phone);
    const {loyaltyAccountId,seller,...snapshot}=result;
    if(snapshot.retryAfterSeconds!==null&&(snapshot.freshness==="stale"||snapshot.dataStatus==="partial"))
      res.setHeader("Retry-After",String(snapshot.retryAfterSeconds));
    // Bind the owner channel to the seller the account was read from.
    const channelToken=createSquareLoyaltyChannelToken(tenantId,environment,loyaltyAccountId,{type:"owner",id:ownerId},
      {merchantId:seller.merchantId,programId:seller.programId,phoneDigest:phoneDigest(tenantId,phone)});
    res.json({...snapshot,channelToken});
  }
  catch(e){failure(req,res,e);}
});
router.get(base+"/loyalty/events",(req:TenantRequest,res)=>{
  const environment=env(req),tenantId=req.tenantId!,ownerId=req.session.staffUserId!;
  const channel=typeof req.query.channel==="string"?req.query.channel:"";
  const claims=readSquareLoyaltyChannelToken(channel,tenantId,environment,{type:"owner",id:ownerId});
  if(!claims?.binding){res.status(401).json({error:"SQUARE_LOYALTY_CHANNEL_INVALID",message:"Refresh the customer lookup to reconnect live updates."});return;}
  const header=req.get("Last-Event-ID");
  const rawCursor=header??(typeof req.query.after==="string"?req.query.after:"0");
  if(!/^\d{1,19}$/.test(rawCursor)||BigInt(rawCursor)>9223372036854775807n){
    res.status(400).json({error:"INVALID_EVENT_CURSOR"});return;
  }
  streamSquareLoyaltyUpdates(req,res,{tenantId,environment,loyaltyAccountId:claims.loyaltyAccountId,after:rawCursor,
    merchantId:claims.binding.merchantId});
});
// Live Square Loyalty pilot: production only, owner or selected-tenant platform admin.
function pilotEnv(req:TenantRequest,res:Response){
  if(env(req)!=="production"){res.status(404).json({error:"NOT_FOUND"});return false;}
  return true;
}
async function pilotCall(req:TenantRequest,res:Response,fn:()=>Promise<void>){
  try{await fn();}
  catch(e){
    if(e instanceof PilotError){res.status(e.status).json({error:e.code,message:e.message});return;}
    req.log.warn({operation:"square_pilot",tenantId:req.tenantId,errorType:e instanceof Error?e.name:typeof e},"Square pilot operation did not complete");
    res.status(503).json({error:"SQUARE_PILOT_UNAVAILABLE",message:"The pilot settings could not be loaded. Try again shortly."});
  }
}
router.get(base+"/pilot",(req:TenantRequest,res)=>{if(!pilotEnv(req,res))return;void pilotCall(req,res,async()=>{res.json(await pilotState(req.tenantId!));});});
router.put(base+"/pilot",(req:TenantRequest,res)=>{
  if(!pilotEnv(req,res))return;
  const body=z.object({enabled:z.boolean()}).strict().safeParse(req.body);
  if(!body.success){res.status(400).json({error:"INVALID_PILOT_SETTING",message:"Choose whether the pilot is on or off."});return;}
  void pilotCall(req,res,async()=>{
    await setPilotEnabled(req.tenantId!,req.session.staffUserId!,body.data.enabled);
    req.log.info({operation:"square_pilot_toggle",tenantId:req.tenantId,staffUserId:req.session.staffUserId,enabled:body.data.enabled},"Square Loyalty pilot setting changed");
    res.json(await pilotState(req.tenantId!));
  });
});
router.post(base+"/pilot/testers",(req:TenantRequest,res)=>{
  if(!pilotEnv(req,res))return;
  const body=z.object({memberId:z.string().uuid()}).strict().safeParse(req.body);
  if(!body.success){res.status(400).json({error:"INVALID_MEMBER",message:"Select a Tenvo member to add to the pilot."});return;}
  void pilotCall(req,res,async()=>{
    await addPilotTester(req.tenantId!,req.session.staffUserId!,body.data.memberId);
    req.log.info({operation:"square_pilot_tester_added",tenantId:req.tenantId,staffUserId:req.session.staffUserId},"Square Loyalty pilot tester added");
    res.status(201).json(await pilotState(req.tenantId!));
  });
});
router.delete(base+"/pilot/testers/:memberId",(req:TenantRequest,res)=>{
  if(!pilotEnv(req,res))return;
  const memberId=z.string().uuid().safeParse(req.params.memberId);
  if(!memberId.success){res.status(404).json({error:"MEMBER_NOT_FOUND",message:"This member is not on the pilot list."});return;}
  void pilotCall(req,res,async()=>{
    await removePilotTester(req.tenantId!,memberId.data);
    req.log.info({operation:"square_pilot_tester_removed",tenantId:req.tenantId,staffUserId:req.session.staffUserId},"Square Loyalty pilot tester removed");
    res.json(await pilotState(req.tenantId!));
  });
});
const selection=z.object({merchantId:z.string().min(1).max(191),locationIds:z.array(z.string().min(1).max(191)).max(200),generation:z.number().int().nonnegative()}).strict();
router.put(base+"/selection",async(req:TenantRequest,res)=>{
  const body=selection.safeParse(req.body);if(!body.success){res.status(400).json({error:"INVALID_SELECTION"});return;}
  try{res.json(await selectSquareLocations(req.tenantId!,env(req),body.data.merchantId,body.data.locationIds,body.data.generation));}catch(e){failure(req,res,e);}
});
router.post(base+"/disconnect",async(req:TenantRequest,res)=>{
  const body=z.object({confirmed:z.literal(true),generation:z.number().int().nonnegative()}).strict().safeParse(req.body);
  if(!body.success){res.status(400).json({error:"CONFIRMATION_REQUIRED",message:"Confirm disconnect before revoking Square access."});return;}
  try{res.json(await disconnectSquare(req.tenantId!,env(req),body.data.generation));}catch(e){failure(req,res,e);}
});
export default router;
