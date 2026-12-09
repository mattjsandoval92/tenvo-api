import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { sql } from 'drizzle-orm';
import { db, pool } from '@workspace/db';
import { authRateLimits, members } from '@workspace/db/schema';
import { tokenHash } from './member-auth';
import { withMemberLifecycleLock } from './member-lifecycle';

let ready: Promise<void> | undefined;
export function ensureMemberReviewLogins(): Promise<void> {
 return ready ??= pool.query(`CREATE TABLE IF NOT EXISTS member_review_logins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  username text NOT NULL CHECK (length(username) BETWEEN 3 AND 128),
  password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,username), UNIQUE(tenant_id,member_id)
 )`).then(()=>undefined).catch(error=>{ready=undefined;throw error;});
}
export function normalizeReviewUsername(value: unknown): string | undefined {
 if(typeof value!=='string')return undefined;
 const username=value.trim().toLowerCase();
 return /^[a-z0-9][a-z0-9._@+-]{2,127}$/.test(username)?username:undefined;
}
export function validReviewPassword(value: unknown): value is string {
 return typeof value==='string'&&value.length>=12&&value.length<=128;
}
// SHA-256 prehash avoids bcrypt's 72-byte truncation while accepting long Unicode passwords.
// Hashing remains bcrypt cost12; no plaintext or reusable password digest is persisted.
const passwordInput=(password:string)=>createHash('sha256').update(password,'utf8').digest('base64');
export async function hashReviewPassword(password:string): Promise<string> {
 if(!validReviewPassword(password))throw Error('Reviewer password must contain 12–128 characters.');
 return bcrypt.hash(passwordInput(password),12);
}
const dummyHash=()=>dummy ??= bcrypt.hash(passwordInput('invalid-reviewer-password-placeholder'),12);
let dummy: Promise<string> | undefined;
async function allowed(scope:string,key:string,maximum:number):Promise<boolean> {
 const started=new Date();started.setMinutes(0,0,0);
 const rows=await db.insert(authRateLimits).values({scope,key,windowStartedAt:started,count:1}).onConflictDoUpdate({target:[authRateLimits.scope,authRateLimits.key,authRateLimits.windowStartedAt],set:{count:sql`${authRateLimits.count}+1`}}).returning({count:authRateLimits.count});
 return (rows[0]?.count??maximum+1)<=maximum;
}
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
async function rateAllowed(tenantId:string,key:string,ip:string,purpose:'login'|'deletion'):Promise<boolean> {
 const results=await Promise.all([
  allowed(`member_review_${purpose}_identity`,`${tenantId}:${digest(key)}`,10),
  allowed(`member_review_${purpose}_ip`,digest(ip),30),
 ]);
 return results.every(Boolean);
}
type Credential={id:string;member_id:string;password_hash:string;expires_at:Date;active:boolean};
async function credential(tenantId:string,where:'username'|'member_id',value:string):Promise<Credential|undefined> {
 await ensureMemberReviewLogins();
 return (await pool.query(`SELECT r.id,r.member_id,r.password_hash,r.expires_at,r.active FROM member_review_logins r
  JOIN members m ON m.id=r.member_id AND m.tenant_id=r.tenant_id
  JOIN tenants t ON t.id=r.tenant_id
  WHERE r.tenant_id=$1 AND r.${where}=$2 AND m.status='active' AND t.status='active' LIMIT 1`,[tenantId,value])).rows[0];
}
export async function hasMemberReviewLogin(tenantId:string,memberId:string):Promise<boolean> {
 await ensureMemberReviewLogins();
 return Boolean((await pool.query('SELECT 1 FROM member_review_logins WHERE tenant_id=$1 AND member_id=$2',[tenantId,memberId])).rowCount);
}
export type ReviewVerification={ok:true;credential:Credential}|{ok:false;reason:'invalid'|'rate_limited'};
async function verify(tenantId:string,key:string,password:unknown,ip:string,purpose:'login'|'deletion'):Promise<ReviewVerification> {
 if(!await rateAllowed(tenantId,key,ip,purpose))return{ok:false,reason:'rate_limited'};
 const row=await credential(tenantId,purpose==='login'?'username':'member_id',key);
 const passwordValid=validReviewPassword(password);
 const matches=await bcrypt.compare(passwordInput(passwordValid?password:'invalid-password-input'),row?.password_hash??await dummyHash());
 if(!passwordValid||!matches||!row?.active||new Date(row.expires_at).getTime()<=Date.now())return{ok:false,reason:'invalid'};
 return {ok:true,credential:row};
}
export async function verifyReviewMemberPassword(tenantId:string,memberId:string,password:unknown,ip:string):Promise<{ok:true}|{ok:false;reason:'invalid'|'rate_limited'}> {
 const verified=await verify(tenantId,memberId,password,ip,'deletion');
 if(!verified.ok)return verified;
 return withMemberLifecycleLock(tenantId,memberId,async client=>{
  const current=(await client.query(`SELECT r.id FROM member_review_logins r JOIN members m ON m.id=r.member_id AND m.tenant_id=r.tenant_id
   WHERE r.id=$1 AND r.tenant_id=$2 AND r.member_id=$3 AND r.active AND r.expires_at>now() AND r.password_hash=$4 AND m.status='active'`,[verified.credential.id,tenantId,memberId,verified.credential.password_hash])).rowCount;
  return current?{ok:true as const}:{ok:false as const,reason:'invalid' as const};
 });
}
type ReviewMember=Pick<typeof members.$inferSelect,'id'|'tenantId'|'email'|'name'|'phone'|'phoneVerifiedAt'|'status'>;
export async function signInReviewMember(tenantId:string,username:unknown,password:unknown,ip:string):Promise<{ok:true;token:string;member:ReviewMember}|{ok:false;reason:'invalid'|'rate_limited'}> {
 const normalized=normalizeReviewUsername(username);
 // Invalid usernames still use the same password check and rate-limit path.
 const verified=await verify(tenantId,normalized??'invalid-username',password,ip,'login');
 if(!normalized||!verified.ok)return verified.ok?{ok:false,reason:'invalid'}:verified;
 return withMemberLifecycleLock(tenantId,verified.credential.member_id,async client=>{
  const valid=(await client.query(`SELECT r.id FROM member_review_logins r JOIN members m ON m.id=r.member_id AND m.tenant_id=r.tenant_id
   WHERE r.id=$1 AND r.tenant_id=$2 AND r.active AND r.expires_at>now() AND r.password_hash=$3 AND m.status='active'`,[verified.credential.id,tenantId,verified.credential.password_hash])).rowCount;
  if(!valid)return{ok:false as const,reason:'invalid' as const};
  // Use this same connection while holding the lifecycle lock. Waiting logins
  // must never exhaust the pool while the lock holder requests a second client.
  const member=(await client.query(`SELECT id,tenant_id AS "tenantId",email,name,phone,phone_verified_at AS "phoneVerifiedAt",status
   FROM members WHERE id=$1 AND tenant_id=$2 AND status='active'`,[verified.credential.member_id,tenantId])).rows[0] as ReviewMember|undefined;
  if(!member)return{ok:false as const,reason:'invalid' as const};
  const token=randomBytes(32).toString('hex');
  await client.query(`INSERT INTO member_sessions(tenant_id,member_id,token_hash,expires_at,device_label) VALUES($1,$2,$3,$4,$5)`,[tenantId,member.id,tokenHash(token),new Date(Math.min(Date.now()+90*24*60*60*1000,new Date(verified.credential.expires_at).getTime())),'Store reviewer member login']);
  return{ok:true as const,token,member};
 });
}

// One reviewer login per business, made from the dashboard so App Store / Play reviewers can get past
// SMS sign-in. The password is generated here and shown once; only its hash is stored.
const REVIEW_NAME='App Store Review';
const reviewUsername=(slug:string)=>normalizeReviewUsername(`review@${slug.replace(/[^a-z0-9-]/gi,'').toLowerCase()||'app'}`)!;
function newReviewPassword():string{
 const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
 const bytes=randomBytes(20);let out='';
 for(const b of bytes)out+=alphabet[b%alphabet.length];
 return `${out.slice(0,5)}-${out.slice(5,10)}-${out.slice(10,15)}-${out.slice(15,20)}`;
}
export type ReviewLoginInfo={username:string;expiresAt:string;active:boolean}|null;
export async function getReviewLoginInfo(tenantId:string):Promise<ReviewLoginInfo>{
 await ensureMemberReviewLogins();
 const row=(await pool.query(`SELECT username,expires_at,active FROM member_review_logins WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 1`,[tenantId])).rows[0];
 return row?{username:row.username,expiresAt:new Date(row.expires_at).toISOString(),active:Boolean(row.active)&&new Date(row.expires_at).getTime()>Date.now()}:null;
}
// Creates the reviewer member and login, or gives the existing one a new password and 90 more days.
export async function issueReviewLogin(tenantId:string,slug:string):Promise<{username:string;password:string;expiresAt:string}>{
 await ensureMemberReviewLogins();
 const password=newReviewPassword(),hash=await hashReviewPassword(password),expiresAt=new Date(Date.now()+90*24*60*60*1000);
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const existing=(await client.query(`SELECT r.id,r.member_id,r.username FROM member_review_logins r JOIN members m ON m.id=r.member_id WHERE r.tenant_id=$1 AND m.status='active' ORDER BY r.created_at DESC LIMIT 1 FOR UPDATE OF r`,[tenantId])).rows[0];
  let username:string;
  if(existing){
   username=existing.username;
   await client.query(`UPDATE member_review_logins SET password_hash=$1,expires_at=$2,active=true WHERE id=$3`,[hash,expiresAt,existing.id]);
   // A new password signs out sessions made with the old one.
   await client.query(`DELETE FROM member_sessions WHERE tenant_id=$1 AND member_id=$2`,[tenantId,existing.member_id]);
  }else{
   username=reviewUsername(slug);
   await client.query(`DELETE FROM member_review_logins WHERE tenant_id=$1`,[tenantId]);
   const member=(await client.query(`INSERT INTO members(tenant_id,name,member_since,status) VALUES($1,$2,now(),'active') RETURNING id`,[tenantId,REVIEW_NAME])).rows[0];
   await client.query(`INSERT INTO member_review_logins(tenant_id,member_id,username,password_hash,active,expires_at) VALUES($1,$2,$3,$4,true,$5)`,[tenantId,member.id,username,hash,expiresAt]);
  }
  await client.query('COMMIT');
  return {username,password,expiresAt:expiresAt.toISOString()};
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
 finally{client.release();}
}
