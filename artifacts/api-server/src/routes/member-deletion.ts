import {hasMemberReviewLogin,verifyReviewMemberPassword} from '../server/member-review-auth';
import { Router } from 'express';
import { requireMember, type AuthenticatedMemberRequest } from '../middlewares/auth';
import { requestMemberSmsCode, verifyMemberSmsCode } from '../server/member-sms-auth';
import { requestMemberCode, verifyMemberCode, clientIp } from '../server/member-auth';
import { deletionStatus, requestAccountDeletion, DeletionError } from '../server/member-deletion';
import { clearMemberBrowserSessionCookie } from '../server/member-browser-session';
const router=Router();
router.use('/me/account-deletion',(_req,res,next)=>{res.set('Cache-Control','no-store');next();});
router.get('/me/account-deletion',requireMember,async(req:AuthenticatedMemberRequest,res,next)=>{
 try {res.json({request:await deletionStatus(req.tenantId!,req.memberId)});}catch(e){next(e);}
});
router.post('/me/account-deletion/code',requireMember,async(req:AuthenticatedMemberRequest,res)=>{
 try {
  const m=req.member;
  if(await hasMemberReviewLogin(req.tenantId!,req.memberId)){res.json({channel:'password'});return;}
  if(m.phone&&m.phoneVerifiedAt){
   const outcome=await requestMemberSmsCode({tenantId:req.tenantId!,phone:m.phone,purpose:'login',ip:clientIp(req.ip)});
   if(outcome!=='ok'){res.status(429).json({message:'Please wait before requesting another code.'});return;}
   res.json({channel:'sms',destination:'••• '+m.phone.slice(-4)});
  }else if(m.email){
   const result=await requestMemberCode(req.tenantId!,m.email,clientIp(req.ip));
   if(result.outcome==='rate_limited'){res.status(429).json({message:'Please wait before requesting another code.'});return;}
   res.json({channel:'email',destination:m.email.replace(/^(.).*(@.*)$/,'$1•••$2')});
  }else res.status(409).json({message:'Verify your phone number in Account before deleting your account.'});
 }catch{res.status(503).json({message:'Unable to send the confirmation code. Your account has not been deleted.'});}
});
router.post('/me/account-deletion',requireMember,async(req:AuthenticatedMemberRequest,res)=>{
 const {mode,code,password}=req.body??{};
 if(!['immediate','period_end'].includes(mode)){res.status(400).json({message:'Choose when to delete and confirm your identity.'});return;}
 try {
  const m=req.member;
  if(await hasMemberReviewLogin(req.tenantId!,req.memberId)){
   if(Object.keys(req.body).some(k=>!['mode','password'].includes(k))){res.status(400).json({message:'Enter your password to confirm deletion.'});return;}
   const verified=await verifyReviewMemberPassword(req.tenantId!,req.memberId,password,clientIp(req.ip));
   if(!verified.ok){res.status(verified.reason==='rate_limited'?429:401).json({error:verified.reason==='rate_limited'?'RATE_LIMITED':'CONFIRMATION_INVALID',message:verified.reason==='rate_limited'?'Too many confirmation attempts. Try again later.':'Your confirmation is invalid or no longer available.'});return;}
  }else{
   if(typeof code!=='string'||!/^\d{4,10}$/.test(code)||Object.keys(req.body).some(k=>!['mode','code'].includes(k))){res.status(400).json({message:'Choose when to delete and enter your confirmation code.'});return;}
   const verified=m.phone&&m.phoneVerifiedAt
    ?await verifyMemberSmsCode({tenantId:req.tenantId!,phone:m.phone,code,purpose:'login',ip:clientIp(req.ip),deviceLabel:'Account deletion confirmation'})
    :m.email?await verifyMemberCode(req.tenantId!,m.email,code,'Account deletion confirmation'):null;
   if(!verified?.ok||verified.member.id!==req.memberId){res.status(401).json({error:'CODE_INVALID',message:'The confirmation code is invalid or expired.'});return;}
  }
  const result=await requestAccountDeletion(req.tenantId!,req.memberId,mode);
  if(result.status==='completed')clearMemberBrowserSessionCookie(res);
  res.json(result);
 }catch(e){
  req.log.error({event:'member_deletion_request_failed'},'Account deletion could not finish; no member or provider data logged');
  if(e instanceof DeletionError){res.status(e.status).json({error:e.code,message:e.message});return;}
  // The durable request is retried by the worker. Never report deletion/cancellation success early.
  res.status(502).json({error:'DELETION_PROCESSING',message:'Your deletion request is saved, but billing verification has not finished. We will retry. You can check its status here.'});
 }
});
export default router;
