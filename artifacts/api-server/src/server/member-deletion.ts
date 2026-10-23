import { createHash } from 'node:crypto';
import { pool, type PoolClient } from "@workspace/db";
import type Stripe from "stripe";
import { ensureMemberDeletion, withMemberLifecycleLock } from "./member-lifecycle";
import { getStripeClient, getTapPassBillingConfiguration } from "./stripe-client";
import { logger } from "../lib/logger";

type Billing = Pick<Stripe,'checkout'|'subscriptions'>;
export type DeleteMode = 'period_end' | 'immediate';
const terminal = new Set(['canceled','incomplete_expired']);
const idOf=(v: unknown): string|undefined => typeof v==='string'?v:v&&typeof v==='object'&&'id' in v?String(v.id):undefined;
export class DeletionError extends Error {constructor(public code:string,message:string,public status=409){super(message);}}

export async function deletionStatus(tenantId:string,memberId:string) {
  await ensureMemberDeletion();
  const r=(await pool.query(`SELECT id,mode,status,scheduled_for AS "scheduledFor",completed_at AS "completedAt"
    FROM member_deletion_requests WHERE tenant_id=$1 AND member_id=$2`,[tenantId,memberId])).rows[0];
  return r ?? null;
}

async function settleBilling(client:PoolClient,tenantId:string,memberId:string,mode:DeleteMode,stripe?:Billing):Promise<Date> {
  const tenant=(await client.query('SELECT stripe_account_id FROM tenants WHERE id=$1',[tenantId])).rows[0];
  if(!tenant)throw new DeletionError('TENANT_NOT_FOUND','Account not found.',404);
  const local=(await client.query(`SELECT m.external_subscription_id,m.stripe_account_id,m.payment_source,m.status,m.current_period_end,p.price_cents
    FROM memberships m JOIN plans p ON p.id=m.plan_id AND p.tenant_id=m.tenant_id WHERE m.tenant_id=$1 AND m.member_id=$2`,[tenantId,memberId])).rows;
  if(local.some(m=>m.payment_source==='stripe'&&!m.external_subscription_id&&['active','past_due'].includes(m.status)))throw new DeletionError('BILLING_REFERENCE_MISSING','Unable to verify a billing reference. Your account has not been deleted.');
  let end=Date.now();
  // Complimentary access may remain until its current period; no renewal exists to stop.
  if(mode==='period_end')for(const m of local)if(m.payment_source!=='stripe'&&m.status==='active'&&m.price_cents>0)end=Math.max(end,+new Date(m.current_period_end));
  const subscriptions=new Set<string>(local.filter(m=>m.payment_source==='stripe'&&m.external_subscription_id).map(m=>m.external_subscription_id));
  const account=tenant.stripe_account_id as string|undefined;
  if(!account){if(subscriptions.size)throw new DeletionError('BILLING_ACCOUNT_UNAVAILABLE','Unable to verify subscription cancellation. Your account has not been deleted.');return new Date(end);}
  for(const m of local)if(m.payment_source==='stripe'&&m.stripe_account_id&&m.stripe_account_id!==account)
    throw new DeletionError('BILLING_ACCOUNT_MISMATCH','Unable to verify the billing account. Your account has not been deleted.');
  stripe ??= await getStripeClient();
  const config=getTapPassBillingConfiguration();
  if(config.mode==='sandbox' && account!==config.expectedConnectedAccountId)throw new DeletionError('BILLING_ACCOUNT_MISMATCH','The sandbox merchant does not match this account.');
  // Checkout can exist before a membership/webhook row. The maximum Checkout lifetime is 24h.
  // Include complete sessions to find delayed/incomplete subscriptions, and close unconsumed sessions.
  for await(const session of stripe.checkout.sessions.list({created:{gte:Math.floor(Date.now()/1000)-48*60*60},limit:100},{stripeAccount:account})) {
    if(session.metadata?.tenantId!==tenantId || session.metadata?.memberId!==memberId)continue;
    let current=session;
    if(current.status==='open') {
      try {current=await stripe.checkout.sessions.expire(current.id,{}, {stripeAccount:account});}
      catch {current=await stripe.checkout.sessions.retrieve(current.id,{}, {stripeAccount:account});if(current.status==='open')throw new DeletionError('CHECKOUT_CLOSE_FAILED','Unable to close a pending payment. Please retry.',502);}
    }
    const sub=idOf(current.subscription);if(sub)subscriptions.add(sub);
  }
  // Validate ownership of every remote subscription before changing any of them.
  const remote=[];
  for(const id of subscriptions){
    const s=await stripe.subscriptions.retrieve(id,{}, {stripeAccount:account});
    if(s.metadata?.tenantId!==tenantId||s.metadata?.memberId!==memberId)
      throw new DeletionError('SUBSCRIPTION_OWNER_MISMATCH','Unable to verify subscription ownership. Your account has not been deleted.');
    if(s.schedule)throw new DeletionError('SUBSCRIPTION_SCHEDULE_UNSUPPORTED','This subscription schedule needs billing support before deletion can finish.');
    remote.push(s);
  }
  for(const s of remote){
    if(terminal.has(s.status))continue;
    const paid=local.find(m=>m.external_subscription_id===s.id&&m.status==='active');
    const paidEnd=paid?+new Date(paid.current_period_end):0;
    if(mode==='period_end'&&paidEnd>Date.now()&&['active','trialing'].includes(s.status)){
      await stripe.subscriptions.update(s.id,{cancel_at_period_end:true,proration_behavior:'none'},{stripeAccount:account});
      await client.query('UPDATE memberships SET cancel_at_period_end=true WHERE tenant_id=$1 AND member_id=$2 AND external_subscription_id=$3',[tenantId,memberId,s.id]);
      end=Math.max(end,paidEnd);
    }else await stripe.subscriptions.cancel(s.id,{invoice_now:false,prorate:false},{stripeAccount:account});
  }
  return new Date(end);
}

// Remove application data, rather than leaving an inactive profile. Payment providers
// retain their own transaction records; no card or invoice details are copied into this receipt.
async function eraseMember(client:PoolClient,tenantId:string,memberId:string,requestId:string) {
  await client.query('BEGIN');
  try {
    const member=(await client.query('SELECT email,phone FROM members WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[tenantId,memberId])).rows[0];
    if(member){
      await client.query('DELETE FROM auth_rate_limits WHERE key=ANY($1::text[])',[[`${tenantId}:${member.phone}`,`${tenantId}:${member.email}`]]);
      await client.query('DELETE FROM member_auth_codes WHERE tenant_id=$1 AND email=$2',[tenantId,member.email]);
      await client.query('DELETE FROM member_phone_challenges WHERE tenant_id=$1 AND (member_id=$2 OR phone=$3)',[tenantId,memberId,member.phone]);
      // Identifiers deliberately become unlinked tombstones, preventing a stale QR/code
      // from ever identifying a different future member. They contain no name/phone/email.
      await client.query(`DELETE FROM admin_audit_logs WHERE tenant_id=$1 AND
        (entity_id=$2 OR entity_id IN(SELECT id FROM memberships WHERE tenant_id=$1 AND member_id=$2)
         OR details::text LIKE '%'||$2::text||'%')`,[tenantId,memberId]);
      if((await client.query("SELECT to_regclass('public.shift4_events') AS name")).rows[0].name)
        await client.query('DELETE FROM shift4_events WHERE tenant_id=$1 AND member_id=$2',[tenantId,memberId]);
      if((await client.query("SELECT to_regclass('public.shift4_ledgers') AS name")).rows[0].name){
        const ledger=(await client.query('SELECT state FROM shift4_ledgers WHERE tenant_id=$1 FOR UPDATE',[tenantId])).rows[0];
        if(ledger){
          const state=ledger.state;
          if(state.version!==1||!Array.isArray(state.balances)||!Array.isArray(state.offers)||!Array.isArray(state.purchases))throw new DeletionError('POS_CACHE_VERSION_UNSUPPORTED','Account deletion is waiting for a POS cache update.');
          state.balances=state.balances.filter(([id]:[string,unknown])=>id!==memberId);
          state.offers=state.offers.filter(([,offer]:[string,{member:string}])=>offer.member!==memberId);
          state.purchases=state.purchases.filter(([,purchase]:[string,{member:string}])=>purchase.member!==memberId);
          await client.query('UPDATE shift4_ledgers SET state=$2,updated_at=now() WHERE tenant_id=$1',[tenantId,state]);
        }
      }
      if((await client.query("SELECT to_regclass('public.shift4_receipts') AS name")).rows[0].name)
        await client.query(`DELETE FROM shift4_receipts WHERE tenant_id=$1 AND
          (strpos(response::text,$2)>0 OR strpos(response::text,$3)>0 OR strpos(response::text,$4)>0)`,[tenantId,memberId,member.phone,member.email]);
      await client.query('DELETE FROM members WHERE tenant_id=$1 AND id=$2',[tenantId,memberId]);
    }
    await client.query("UPDATE member_deletion_requests SET status='completed',completed_at=now(),member_id=NULL WHERE id=$1 AND tenant_id=$2",[requestId,tenantId]);
    await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK');throw e;}
}

async function finishLocked(client:PoolClient,tenantId:string,memberId:string,request:any,stripe?:Billing) {
  const dueScheduled=request.status==='scheduled' && +new Date(request.scheduled_for)<=Date.now();
  const end=await settleBilling(client,tenantId,memberId,dueScheduled?'immediate':request.mode,stripe);
  if(!dueScheduled&&request.mode==='period_end'&&+end>Date.now()+1000){
    await client.query("UPDATE member_deletion_requests SET status='scheduled',scheduled_for=$2,next_attempt_at=$2 WHERE id=$1",[request.id,end]);
    return {id:request.id,status:'scheduled',mode:request.mode,scheduledFor:end.toISOString()};
  }
  await eraseMember(client,tenantId,memberId,request.id);
  return {id:request.id,status:'completed',mode:request.mode,scheduledFor:new Date().toISOString()};
}

export async function requestAccountDeletion(tenantId:string,memberId:string,mode:DeleteMode,stripe?:Billing) {
  return withMemberLifecycleLock(tenantId,memberId,async client=>{
    const member=(await client.query('SELECT id FROM members WHERE tenant_id=$1 AND id=$2',[tenantId,memberId])).rows[0];
    if(!member)throw new DeletionError('ACCOUNT_NOT_FOUND','Account not found.',404);
    const request=(await client.query(`INSERT INTO member_deletion_requests(tenant_id,member_id,mode,status,member_digest)
      VALUES($1,$2,$3,'preparing',$4) ON CONFLICT(member_id) DO UPDATE SET
      mode=CASE WHEN EXCLUDED.mode='immediate' THEN 'immediate' ELSE member_deletion_requests.mode END,
      next_attempt_at=now() RETURNING *`,[tenantId,memberId,mode,createHash('sha256').update(`${tenantId}:${memberId}`).digest('hex')])).rows[0];
    // This durable row blocks new Checkout even when a provider error interrupts processing.
    try{return await finishLocked(client,tenantId,memberId,request,stripe);}
    catch(e){await client.query("UPDATE member_deletion_requests SET next_attempt_at=now()+interval '5 minutes' WHERE id=$1",[request.id]);throw e;}
  });
}

export async function processDueAccountDeletions(filter?:{tenantId:string;memberId:string},stripe?:Billing) {
  await ensureMemberDeletion();
  const requests=(await pool.query(`SELECT tenant_id,member_id FROM member_deletion_requests
    WHERE member_id IS NOT NULL AND status<>'completed' AND scheduled_for<=now()
    AND ($1::uuid IS NULL OR tenant_id=$1) AND ($2::uuid IS NULL OR member_id=$2)
    AND ($1::uuid IS NOT NULL OR next_attempt_at<=now()) ORDER BY next_attempt_at LIMIT 20`,[filter?.tenantId??null,filter?.memberId??null])).rows;
  for(const row of requests) await withMemberLifecycleLock(row.tenant_id,row.member_id,async client=>{
    const request=(await client.query("SELECT * FROM member_deletion_requests WHERE tenant_id=$1 AND member_id=$2 AND status<>'completed' AND scheduled_for<=now()",[row.tenant_id,row.member_id])).rows[0];
    if(!request)return;
    try{await finishLocked(client,row.tenant_id,row.member_id,request,stripe);}
    catch(e){await client.query("UPDATE member_deletion_requests SET next_attempt_at=now()+interval '5 minutes' WHERE id=$1",[request.id]);throw e;}
  });
}
export function startAccountDeletionWorker(){
  const run=()=>processDueAccountDeletions().catch(()=>logger.error({event:'member_deletion_retry_failed'},'Account deletion will retry; no provider or member data logged'));
  void run();return setInterval(run,60000).unref();
}

// Late signed billing events for a deleted account must not recreate it or endlessly retry.
// This receipt has only a one-way account reference; no deleted name/phone/email is retained.
export async function isDeletedMemberStripeEvent(event:Stripe.Event):Promise<boolean>{
 const object=event.data.object as unknown as {metadata?:Record<string,string>;parent?:{subscription_details?:{metadata?:Record<string,string>}}};
 const metadata=object.metadata?.memberId?object.metadata:object.parent?.subscription_details?.metadata;
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 if(!event.account||!uuid.test(metadata?.tenantId??'')||!uuid.test(metadata?.memberId??''))return false;
 await ensureMemberDeletion();
 const digest=createHash('sha256').update(`${metadata!.tenantId}:${metadata!.memberId}`).digest('hex');
 const found=await pool.query(`SELECT 1 FROM member_deletion_requests r JOIN tenants t ON t.id=r.tenant_id
   WHERE r.tenant_id=$1 AND r.member_digest=$2 AND r.status='completed' AND t.stripe_account_id=$3
   AND (SELECT count(*) FROM tenants WHERE stripe_account_id=$3)=1`,[metadata!.tenantId,digest,event.account]);
 return !!found.rowCount;
}
