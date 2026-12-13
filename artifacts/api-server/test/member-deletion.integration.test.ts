import {ensureCardUnlocks} from '../src/routes/card-unlocks';
import {ensureSignupPreferences} from '../src/routes/signup';
import {ensureLaunchFeatures} from '../src/routes/launch-features';
import {ensurePush} from '../src/routes/push';
import {ensureStaffVisits} from '../src/routes/staff-activity';
import {afterAll,beforeAll,describe,it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {pool} from '@workspace/db';
import request from 'supertest';
import app from '../src/app';
import {ensureMemberDeletion,withMemberLifecycleLock,assertMemberCanSubscribe} from '../src/server/member-lifecycle';
import {requestAccountDeletion,processDueAccountDeletions,deletionStatus,isDeletedMemberStripeEvent} from '../src/server/member-deletion';
import {createSubscriptionCheckout} from '../src/server/services/stripe-billing';
import {setMemberSmsVerifierForTests} from '../src/server/member-sms-auth';
import {tokenHash} from '../src/server/member-auth';
const enabled=process.env.STRIPE_BILLING_TEST_DATABASE==='true';
let tenant='',plan='',otherTenant='';const members:string[]=[];
const account='acct_1UJmcvGR7keIHPVL';const suffix=randomUUID();
async function member(){const id=(await pool.query("INSERT INTO members(tenant_id,name,phone,phone_verified_at) VALUES($1,'Deletion Test',$2,now()) RETURNING id",[tenant,'+1714555'+String(2000+members.length)])).rows[0].id;members.push(id);return id;}
function stripeFor(memberId:string,{sessions=[],fail=false,foreign=false}:any={}){
 const state={status:'active',metadata:{tenantId:tenant,memberId:foreign?randomUUID():memberId},id:'sub_'+memberId,schedule:null};
 const subscriptions={retrieve:vi.fn(async()=>state),update:vi.fn(async()=>state),cancel:vi.fn(async()=>{if(fail)throw Error('Unavailable');state.status='canceled';return state;})};
 const checkout={sessions:{list:vi.fn(()=>({async *[Symbol.asyncIterator](){for(const x of sessions)yield x;}})),expire:vi.fn(async(id:string)=>({...sessions.find((x:any)=>x.id===id),status:'expired'})),retrieve:vi.fn(),create:vi.fn()}};
 return {subscriptions,checkout,state};
}
async function paid(id:string){await pool.query("INSERT INTO memberships(tenant_id,member_id,plan_id,status,payment_source,external_subscription_id,stripe_account_id,current_period_start,current_period_end) VALUES($1,$2,$3,'active','stripe',$4,$5,now(),now()+interval '30 days')",[tenant,id,plan,'sub_'+id,account]);}
const cast=(s:any)=>s as Parameters<typeof requestAccountDeletion>[3];
describe.skipIf(!enabled)('member account deletion',()=>{
 beforeAll(async()=>{
  const db=(await pool.query('SELECT current_database() AS name')).rows[0].name;
  if(!/^tenvo_club_test_[a-f0-9]{32}$/.test(db))throw Error('Deletion integration tests require a disposable club test database');
  await ensureCardUnlocks();await ensureMemberDeletion();await ensureSignupPreferences();await ensureLaunchFeatures();await ensurePush();await ensureStaffVisits();
  tenant=(await pool.query("INSERT INTO tenants(slug,name,operating_mode,stripe_account_id) VALUES($1,'Deletion tenant','club',$2) RETURNING id",['delete-'+suffix,account])).rows[0].id;
  otherTenant=(await pool.query("INSERT INTO tenants(slug,name,operating_mode) VALUES($1,'Other deletion tenant','club') RETURNING id",['delete-other-'+suffix])).rows[0].id;
  plan=(await pool.query("INSERT INTO plans(tenant_id,name,program,price_cents,billing_cadence) VALUES($1,'Deletion paid plan','club',1500,'monthly') RETURNING id",[tenant])).rows[0].id;
 });
 afterAll(async()=>{if(tenant){await pool.query('DELETE FROM shift4_receipts WHERE tenant_id=$1',[tenant]);await pool.query('DELETE FROM shift4_ledgers WHERE tenant_id=$1',[tenant]);await pool.query('DELETE FROM tenants WHERE id=ANY($1::uuid[])',[[tenant,otherTenant]]);}setMemberSmsVerifierForTests(undefined);});
 it('persists the new included card finishes without granting earned collector cards',async()=>{
  const id=await member(),token=randomUUID();await pool.query("INSERT INTO member_sessions(tenant_id,member_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[tenant,id,tokenHash(token)]);
  for(const themeId of ['sapphire','rose','petrol']){
   const selected=await request(app).post('/api/me/card-unlocks/select').set('X-Tenant-Id','delete-'+suffix).set('Authorization','Bearer '+token).send({themeId}).expect(200);expect(selected.body.selectedTheme).toBe(themeId);
   const wallet=await request(app).get('/api/me/card-unlocks').set('X-Tenant-Id','delete-'+suffix).set('Authorization','Bearer '+token).expect(200);expect(wallet.body.selectedTheme).toBe(themeId);
  }
  await request(app).post('/api/me/card-unlocks/select').set('X-Tenant-Id','delete-'+suffix).set('Authorization','Bearer '+token).send({themeId:'local'}).expect(403);
  await request(app).post('/api/me/card-unlocks/select').send({themeId:'petrol'}).expect(401);
 });
 it('removes free account, sessions and consent, leaving an unlinked identifier tombstone',async()=>{
  const id=await member(),s=stripeFor(id);
  await pool.query("INSERT INTO member_sessions(tenant_id,member_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[tenant,id,tokenHash(randomUUID())]);
  await pool.query("INSERT INTO member_signup_preferences(member_id,tenant_id,email,marketing_sms,marketing_email,birthday_burger,consent_version) VALUES($1,$2,'test@example.test',true,true,true,'test')",[id,tenant]);
  await pool.query("INSERT INTO member_identifiers(tenant_id,member_id,lookup_code,qr_token) VALUES($1,$2,'9041',$3)",[tenant,id,randomUUID().replaceAll('-','')]);
  expect((await requestAccountDeletion(tenant,id,'period_end',cast(s))).status).toBe('completed');
  expect((await pool.query('SELECT id FROM members WHERE id=$1',[id])).rowCount).toBe(0);
  expect((await pool.query('SELECT id FROM member_sessions WHERE member_id=$1',[id])).rowCount).toBe(0);
  expect((await pool.query('SELECT member_id FROM member_signup_preferences WHERE member_id=$1',[id])).rowCount).toBe(0);
  expect((await pool.query("SELECT member_id FROM member_identifiers WHERE tenant_id=$1 AND lookup_code='9041'",[tenant])).rows[0].member_id).toBeNull();
 });
 it('does not accept another tenant member identity',async()=>{
  const id=await member();await expect(requestAccountDeletion(otherTenant,id,'immediate',cast(stripeFor(id)))).rejects.toMatchObject({code:'ACCOUNT_NOT_FOUND'});
  expect((await pool.query('SELECT id FROM members WHERE id=$1',[id])).rowCount).toBe(1);
 });
 it('keeps paid access, stops renewal, blocks new Checkout and reuses the request',async()=>{
  const id=await member();await paid(id);const s=stripeFor(id);
  const first=await requestAccountDeletion(tenant,id,'period_end',cast(s)),again=await requestAccountDeletion(tenant,id,'period_end',cast(s));
  expect(first.status).toBe('scheduled');expect(again.id).toBe(first.id);
  expect(s.subscriptions.update).toHaveBeenCalledWith('sub_'+id,{cancel_at_period_end:true,proration_behavior:'none'},{stripeAccount:account});
  expect(s.subscriptions.cancel).not.toHaveBeenCalled();
  expect((await pool.query('SELECT status,cancel_at_period_end FROM memberships WHERE member_id=$1',[id])).rows[0]).toEqual({status:'active',cancel_at_period_end:true});
  await expect(createSubscriptionCheckout(tenant,id,plan,s as any)).rejects.toMatchObject({code:'ACCOUNT_DELETION_PENDING'});
  expect(s.checkout.sessions.create).not.toHaveBeenCalled();
 });
 it('deletes at the scheduled date and prevents further billing',async()=>{
  const id=await member();await paid(id);const s=stripeFor(id);await requestAccountDeletion(tenant,id,'period_end',cast(s));
  await pool.query("UPDATE member_deletion_requests SET scheduled_for=now()-interval '1 second',next_attempt_at=now()-interval '1 second' WHERE member_id=$1",[id]);
  await processDueAccountDeletions({tenantId:tenant,memberId:id},cast(s));
  expect(s.subscriptions.cancel).toHaveBeenCalledWith('sub_'+id,{invoice_now:false,prorate:false},{stripeAccount:account});
  expect((await pool.query('SELECT id FROM members WHERE id=$1',[id])).rowCount).toBe(0);
 });
 it('allows immediate deletion of a scheduled paid account',async()=>{
  const id=await member();await paid(id);const s=stripeFor(id);await requestAccountDeletion(tenant,id,'period_end',cast(s));
  expect((await requestAccountDeletion(tenant,id,'immediate',cast(s))).status).toBe('completed');expect(s.subscriptions.cancel).toHaveBeenCalledTimes(1);
 });
 it('expires open Checkout and cancels a delayed subscription not yet in the database',async()=>{
  const id=await member();const sessions=[{id:'cs_open',status:'open',metadata:{tenantId:tenant,memberId:id},subscription:null},{id:'cs_complete',status:'complete',metadata:{tenantId:tenant,memberId:id},subscription:'sub_'+id},{id:'cs_other',status:'open',metadata:{tenantId:otherTenant,memberId:randomUUID()},subscription:null}];
  const s=stripeFor(id,{sessions});await requestAccountDeletion(tenant,id,'immediate',cast(s));
  expect(s.checkout.sessions.expire).toHaveBeenCalledTimes(1);expect(s.subscriptions.cancel).toHaveBeenCalledTimes(1);
 });
 it('preserves a retryable request and account when Stripe fails',async()=>{
  const id=await member();await paid(id);const failing=stripeFor(id,{fail:true});
  await expect(requestAccountDeletion(tenant,id,'immediate',cast(failing))).rejects.toThrow('Unavailable');
  expect((await deletionStatus(tenant,id)).status).toBe('preparing');
  expect((await pool.query('SELECT id FROM members WHERE id=$1',[id])).rowCount).toBe(1);
  await expect(withMemberLifecycleLock(tenant,id,c=>assertMemberCanSubscribe(c,tenant,id))).rejects.toMatchObject({code:'ACCOUNT_DELETION_PENDING'});
  await processDueAccountDeletions({tenantId:tenant,memberId:id},cast(stripeFor(id)));
  expect((await pool.query('SELECT id FROM members WHERE id=$1',[id])).rowCount).toBe(0);
 });
 it('fails closed for subscription ownership mismatch',async()=>{
  const id=await member();await paid(id);const s=stripeFor(id,{foreign:true});
  await expect(requestAccountDeletion(tenant,id,'immediate',cast(s))).rejects.toMatchObject({code:'SUBSCRIPTION_OWNER_MISMATCH'});
  expect(s.subscriptions.cancel).not.toHaveBeenCalled();expect((await pool.query('SELECT id FROM members WHERE id=$1',[id])).rowCount).toBe(1);
 });
 it('serializes Checkout creation and deletion across connections',async()=>{
  const id=await member();let release!:()=>void,entered!:()=>void;
  const gate=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r);
  const checkout=withMemberLifecycleLock(tenant,id,async client=>{await assertMemberCanSubscribe(client,tenant,id);entered();await gate;});
  await started;const deletion=requestAccountDeletion(tenant,id,'immediate',cast(stripeFor(id)));
  await new Promise(r=>setTimeout(r,50));expect(await deletionStatus(tenant,id)).toBeNull();release();await checkout;expect((await deletion).status).toBe('completed');
 });
 it('requires authentication and a new valid confirmation code',async()=>{
  await request(app).post('/api/me/account-deletion').send({mode:'immediate',code:'867530'}).expect(401);
  const id=await member(),token=randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','');
  await pool.query("INSERT INTO member_sessions(tenant_id,member_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[tenant,id,tokenHash(token)]);
  await request(app).post('/api/me/account-deletion').set('Authorization','Bearer '+token).send({mode:'immediate',code:'000000'}).expect(401);
  expect((await pool.query('SELECT id FROM members WHERE id=$1',[id])).rowCount).toBe(1);
 });
 it('completes confirmed phone deletion and revokes every session',async()=>{
  const phone='+17145552999';const id=(await pool.query("INSERT INTO members(tenant_id,name,phone,phone_verified_at) VALUES($1,'Delete Me',$2,now()) RETURNING id",[otherTenant,phone])).rows[0].id;
  const token=randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','');
  await pool.query("INSERT INTO member_sessions(tenant_id,member_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[otherTenant,id,tokenHash(token)]);
  setMemberSmsVerifierForTests({async start(){return {sid:'isolated-deletion-test'}},async check(_phone,code){return code==='867530'?'approved':'invalid'}});
  await request(app).post('/api/me/account-deletion/code').set('Authorization','Bearer '+token).send({}).expect(200);
  await request(app).post('/api/me/account-deletion').set('Authorization','Bearer '+token).send({mode:'immediate',code:'000000'}).expect(401);
  const result=await request(app).post('/api/me/account-deletion').set('Authorization','Bearer '+token).send({mode:'immediate',code:'867530'}).expect(200);
  expect(result.body.status).toBe('completed');
  await request(app).get('/api/me').set('Authorization','Bearer '+token).expect(401);
  expect((await pool.query('SELECT id FROM member_sessions WHERE member_id=$1',[id])).rowCount).toBe(0);
  setMemberSmsVerifierForTests(undefined);
 });
 it('ignores late events only for the deleted account and its verified merchant',async()=>{
  const id=await member();await requestAccountDeletion(tenant,id,'immediate',cast(stripeFor(id)));
  const event={account,type:'customer.subscription.deleted',data:{object:{metadata:{tenantId:tenant,memberId:id}}}} as any;
  expect(await isDeletedMemberStripeEvent(event)).toBe(true);
  expect(await isDeletedMemberStripeEvent({...event,account:'acct_other'})).toBe(false);
  expect(await isDeletedMemberStripeEvent({...event,data:{object:{metadata:{tenantId:otherTenant,memberId:id}}}})).toBe(false);
 });
 it('scrubs only the deleted member from POS balance and response caches',async()=>{
  const id=await member(),other=await member();
  const state={version:1,balances:[[id,100],[other,200]],offers:[['one',{member:id}],['two',{member:other}]],purchases:[['one',{member:id}],['two',{member:other}]]};
  await pool.query('INSERT INTO shift4_ledgers(tenant_id,state) VALUES($1,$2) ON CONFLICT(tenant_id) DO UPDATE SET state=EXCLUDED.state',[tenant,state]);
  await pool.query('INSERT INTO shift4_receipts(tenant_id,signature,response) VALUES($1,$2,$3)',[tenant,randomUUID(),{memberGuid:id,name:'Deletion Test'}]);
  await requestAccountDeletion(tenant,id,'immediate',cast(stripeFor(id)));
  const saved=(await pool.query('SELECT state FROM shift4_ledgers WHERE tenant_id=$1',[tenant])).rows[0].state;
  expect(saved.balances).toEqual([[other,200]]);expect(saved.offers).toEqual([['two',{member:other}]]);expect(saved.purchases).toEqual([['two',{member:other}]]);
  expect((await pool.query('SELECT id FROM shift4_receipts WHERE tenant_id=$1 AND strpos(response::text,$2)>0',[tenant,id])).rowCount).toBe(0);
 });
 it('serves a public web path without third-party scripts or storing auth in the URL',async()=>{
  const r=await request(app).get('/delete-account/delete-'+suffix).expect(200);
  expect(r.headers['cache-control']).toBe('no-store');expect(r.headers['content-security-policy']).toContain("connect-src 'self'");expect(r.text).toContain('Delete your member account');expect(r.text).not.toContain('localStorage');
 });
});

// Password review access is an ordinary member session, never a staff shortcut.
import {ensureMemberReviewLogins,hashReviewPassword,normalizeReviewUsername} from '../src/server/member-review-auth';
describe.skipIf(!enabled)('store reviewer member password authentication',()=>{
 let reviewTenant='',reviewOther='',passwordHash='',sequence=0;
 const password='Review-only random password52!';
 async function reviewer(options:{expired?:boolean;active?:boolean;memberStatus?:string}={}){
  const memberId=(await pool.query("INSERT INTO members(tenant_id,name,phone,phone_verified_at,status) VALUES($1,'Store Review Member',$2,now(),$3) RETURNING id",[reviewTenant,'+17145556'+String(++sequence).padStart(3,'0'),options.memberStatus??'active'])).rows[0].id;
  const username='review-'+memberId;
  await pool.query('INSERT INTO member_review_logins(tenant_id,member_id,username,password_hash,active,expires_at) VALUES($1,$2,$3,$4,$5,$6)',[reviewTenant,memberId,username,passwordHash,options.active??true,new Date(Date.now()+(options.expired?-86400000:86400000))]);
  return{memberId,username};
 }
 const login=(username:string,secret=password,tenant=reviewTenant)=>request(app).post('/api/auth/review-sign-in').set('X-Tenant-Id',tenant).send({username,password:secret});
 beforeAll(async()=>{
  const name=(await pool.query('SELECT current_database() AS name')).rows[0].name;
  if(!/^tenvo_club_test_[a-f0-9]{32}$/.test(name))throw Error('Reviewer tests require a disposable club test database');
  await ensureMemberDeletion();await ensureMemberReviewLogins();
  reviewTenant=(await pool.query("INSERT INTO tenants(slug,name,operating_mode) VALUES($1,'Reviewer test tenant','club') RETURNING id",['review-'+suffix])).rows[0].id;
  reviewOther=(await pool.query("INSERT INTO tenants(slug,name,operating_mode) VALUES($1,'Other reviewer tenant','club') RETURNING id",['review-other-'+suffix])).rows[0].id;
  passwordHash=await hashReviewPassword(password);
 });
 afterAll(async()=>{if(reviewTenant)await pool.query('DELETE FROM tenants WHERE id=ANY($1::uuid[])',[[reviewTenant,reviewOther]]);});
 it('uses bounded normalized usernames and hashes the full long password',async()=>{
  expect(normalizeReviewUsername('  Review.User@Example.Test  ')).toBe('review.user@example.test');
  expect(normalizeReviewUsername('ab')).toBeUndefined();expect(normalizeReviewUsername('x'.repeat(129))).toBeUndefined();
  await expect(hashReviewPassword('too-short')).rejects.toThrow();
  const row=await reviewer();
  const long='Z'.repeat(80)+'correct-tail';
  await pool.query('UPDATE member_review_logins SET password_hash=$1 WHERE member_id=$2',[await hashReviewPassword(long),row.memberId]);
  await login(row.username,'Z'.repeat(80)+'different-tail').expect(401);
  await login(row.username,long).expect(200);
 },15000);
 it('returns a normal tenant-scoped member token and complete profile',async()=>{
  const row=await reviewer();const result=await login(row.username).expect(200);
  expect(result.body.token).toBeTypeOf('string');expect(result.body.member).toMatchObject({id:row.memberId,name:'Store Review Member',profileComplete:true,phoneVerified:true});
  await request(app).get('/api/me').set('X-Tenant-Id',reviewTenant).set('Authorization','Bearer '+result.body.token).expect(200);
  await request(app).post('/api/staff/club/lookup').set('X-Tenant-Id',reviewTenant).set('Authorization','Bearer '+result.body.token).send({phone:result.body.member.phone}).expect(401);
  const session=(await pool.query('SELECT expires_at FROM member_sessions WHERE member_id=$1',[row.memberId])).rows[0];
  const credentialExpiry=(await pool.query('SELECT expires_at FROM member_review_logins WHERE member_id=$1',[row.memberId])).rows[0].expires_at;
  expect(new Date(session.expires_at).getTime()).toBeLessThanOrEqual(new Date(credentialExpiry).getTime());
 });
 it('does not enumerate missing credentials or wrong passwords and rejects another tenant',async()=>{
  const row=await reviewer();const wrong=await login(row.username,'incorrect-password').expect(401);
  const missing=await login('missing-review-'+suffix).expect(401);expect(missing.body).toEqual(wrong.body);
  const other=await login(row.username,password,reviewOther).expect(401);expect(other.body).toEqual(wrong.body);
 });
 it('rejects expired and inactive credentials and inactive members',async()=>{
  for(const options of [{expired:true},{active:false},{memberStatus:'inactive'}]){
   const row=await reviewer(options);await login(row.username).expect(401);
   expect((await pool.query('SELECT id FROM member_sessions WHERE member_id=$1',[row.memberId])).rowCount).toBe(0);
  }
 });
 it('rate limits password attempts without issuing sessions',async()=>{
  const row=await reviewer();
  for(let i=0;i<10;i++)await login(row.username,'incorrect-password').expect(401);
  await login(row.username).expect(429);
  expect((await pool.query('SELECT id FROM member_sessions WHERE member_id=$1',[row.memberId])).rowCount).toBe(0);
 },20000);
 it('serializes concurrent reviewer logins without needing a second locked pool connection',async()=>{
  const row=await reviewer();
  const responses=await Promise.all(Array.from({length:5},()=>login(row.username)));
  expect(responses.map(r=>r.status)).toEqual([200,200,200,200,200]);
  expect(new Set(responses.map(r=>r.body.token)).size).toBe(5);
  expect((await pool.query('SELECT count(*)::int AS count FROM member_sessions WHERE member_id=$1',[row.memberId])).rows[0].count).toBe(5);
 },15000);
 it('requires fresh reviewer password for deletion and cascades the credential with sessions',async()=>{
  const row=await reviewer();const result=await login(row.username).expect(200);
  const auth=(path:string)=>request(app).post(path).set('X-Tenant-Id',reviewTenant).set('Authorization','Bearer '+result.body.token);
  const channel=await auth('/api/me/account-deletion/code').send({}).expect(200);expect(channel.body).toEqual({channel:'password'});
  await auth('/api/me/account-deletion').send({mode:'immediate',code:'867530'}).expect(400);
  const sessionCount=(await pool.query('SELECT count(*)::int AS count FROM member_sessions WHERE member_id=$1',[row.memberId])).rows[0].count;
  await auth('/api/me/account-deletion').send({mode:'immediate',password:'incorrect-password'}).expect(401);
  expect((await pool.query('SELECT count(*)::int AS count FROM member_sessions WHERE member_id=$1',[row.memberId])).rows[0].count).toBe(sessionCount);
  const deleted=await auth('/api/me/account-deletion').send({mode:'period_end',password}).expect(200);expect(deleted.body.status).toBe('completed');
  expect((await pool.query('SELECT id FROM member_review_logins WHERE member_id=$1',[row.memberId])).rowCount).toBe(0);
  expect((await pool.query('SELECT id FROM member_sessions WHERE member_id=$1',[row.memberId])).rowCount).toBe(0);
  await request(app).get('/api/me').set('X-Tenant-Id',reviewTenant).set('Authorization','Bearer '+result.body.token).expect(401);
  await login(row.username).expect(401);
 });
});
