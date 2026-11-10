import {Router,type IRouter,type Response} from "express";
import {z} from "zod";
import {requireStaff} from "../middlewares/auth";
import type {TenantRequest} from "../server/request-context";
import {beginSquare,completeSquare,consumeSquareState,disconnectSquare,refreshSquare,selectSquareLocations,squareState} from "../server/square/connections";
import {configuration,environmentSchema,SquareError,type SquareEnvironment} from "../server/square/provider";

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
  req.log.warn({operation:"square_connection",tenantId:req.tenantId,environment:req.params.environment,reason},"Square connection operation did not complete");
  const status=reason==="setup_needed"||reason==="storage"?503:reason==="provider"?502:reason==="authorization"||reason==="conflict"?409:400;
  res.status(status).json({error:"SQUARE_UNAVAILABLE",reason,message:reason==="setup_needed"?"Square application setup is incomplete. Ask the Tenvo administrator to complete configuration.":
    reason==="conflict"?"The connection changed. Refresh this page before trying again.":reason==="authorization"?"Square authorization is no longer valid. Reconnect the seller account.":
    reason==="invalid_selection"?"Choose locations from the current authorized merchant.":"Square could not complete this request. Refresh status or try again."});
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
