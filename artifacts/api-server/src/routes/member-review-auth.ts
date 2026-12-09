import { Router } from 'express';
import { resolveTenant } from '../server/tenant-resolution';
import type { TenantRequest } from '../server/request-context';
import { signInReviewMember, getReviewLoginInfo, issueReviewLogin } from '../server/member-review-auth';
import { requireStaff } from '../middlewares/auth';
import { pool } from '@workspace/db';
import { clientIp, normalizeMemberPhone } from '../server/member-auth';
import { setMemberBrowserSessionCookie } from '../server/member-browser-session';
const router=Router();
router.post('/auth/review-sign-in',resolveTenant,async(req:TenantRequest,res)=>{
 res.set('Cache-Control','no-store');
 if(!req.tenant)return;
 try {
  const {username,password}=req.body??{};
  if(Object.keys(req.body??{}).some(k=>!['username','password'].includes(k))){res.status(401).json({error:'REVIEW_SIGN_IN_INVALID',message:'Sign-in details are invalid or no longer available.'});return;}
  const result=await signInReviewMember(req.tenant.id,username,password,clientIp(req.ip));
  if(!result.ok){
   if(result.reason==='rate_limited')res.status(429).json({error:'RATE_LIMITED',message:'Too many sign-in attempts. Try again later.'});
   else res.status(401).json({error:'REVIEW_SIGN_IN_INVALID',message:'Sign-in details are invalid or no longer available.'});
   return;
  }
  const m=result.member,name=m.name.trim(),phone=m.phone??null;
  const member={id:m.id,email:m.email,name:m.name,phone,phoneVerified:Boolean(m.phoneVerifiedAt),status:m.status,profileComplete:name.length>=2&&name.length<=80&&Boolean(normalizeMemberPhone(phone))};
  if(req.get('X-Tenvo-Member-Browser')==='true'){
   await setMemberBrowserSessionCookie(res,result.token);res.json({member});return;
  }
  res.json({token:result.token,member});
 }catch{
  req.log.error({event:'member_review_sign_in_failed'},'Reviewer member sign-in unavailable');
  res.status(503).json({error:'REVIEW_SIGN_IN_UNAVAILABLE',message:'Sign-in is temporarily unavailable. Please try again.'});
 }
});
// Dashboard: the business's App Store reviewer login. GET shows whether one exists; POST makes one or
// replaces its password, and is the only time the password is ever shown.
router.get('/admin/app-review-login',requireStaff('manager'),async(req:TenantRequest,res,next)=>{
 res.set('Cache-Control','no-store');
 try{res.json({login:await getReviewLoginInfo(req.tenantId!)});}catch(e){next(e);}
});
router.post('/admin/app-review-login',requireStaff('manager'),async(req:TenantRequest,res,next)=>{
 res.set('Cache-Control','no-store');
 try{
  const slug=(await pool.query('SELECT slug FROM tenants WHERE id=$1',[req.tenantId])).rows[0]?.slug??'app';
  res.json({login:await issueReviewLogin(req.tenantId!,slug)});
 }catch(e){next(e);}
});
export default router;
