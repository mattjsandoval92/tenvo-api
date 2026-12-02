import {createHash,randomBytes} from "node:crypto";
import {pool,type PoolClient} from "@workspace/db";
import {logger} from "../../lib/logger";
import {configuration,configured,decrypt,encrypt,exchange,forgetSellerVerifications,renew,snapshot,squareJson,SquareError,SQUARE_SCOPES,type SquareEnvironment} from "./provider";
import {squareWebhookStatus} from "./webhooks";
import {forgetBalanceSnapshots} from "./balance-store";
import {forgetSquareReadCaches} from "./read-cache";

/** A reconnect, refresh or disconnect ends every reuse of earlier Square reads for the restaurant. */
async function forgetSquareReads(environment:SquareEnvironment,tenant:string){
  forgetSellerVerifications(environment,tenant);
  forgetSquareReadCaches(environment,tenant);
  await forgetBalanceSnapshots(environment,tenant).catch(()=>undefined);
}

const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
type Row=Record<string,any>;
async function locked<T>(tenant:string,environment:SquareEnvironment,fn:(client:PoolClient,row:Row)=>Promise<T>):Promise<T>{
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query("INSERT INTO tenant_square_connections(tenant_id,environment) VALUES($1,$2) ON CONFLICT DO NOTHING",[tenant,environment]);
    const row=(await client.query("SELECT * FROM tenant_square_connections WHERE tenant_id=$1 AND environment=$2 FOR UPDATE",[tenant,environment])).rows[0];
    const result=await fn(client,row);await client.query("COMMIT");return result;
  }catch(e){await client.query("ROLLBACK");if((e as any)?.code==="23505")throw new SquareError("conflict");throw e;}
  finally{client.release();}
}
export async function squareState(tenant:string,environment:SquareEnvironment){
  const config=configuration(environment);
  let row:Row|undefined,storageReady=true;
  try{row=(await pool.query("SELECT * FROM tenant_square_connections WHERE tenant_id=$1 AND environment=$2",[tenant,environment])).rows[0];}
  catch(e){if((e as any)?.code!=="42P01")throw e;storageReady=false;}
  const permissions:string[]=row?.permissions??[];
  let status=row?.status??"disconnected";
  if(status==="connected"&&(!row?.expires_at||new Date(row.expires_at).getTime()<=Date.now()))status="expired";
  if(config.missing.length||!storageReady)status="setup_needed";
  if(row?.application_id&&row.application_id!==config.appId&&config.missing.length===0)status="needs_reconnect";
  const selected:string[]=row?.selected_location_ids??[],savedLoyalty=row?.loyalty??{status:"not_checked",programId:null,locationIds:[]};
  const loyalty={
    status:savedLoyalty.status??"not_checked",
    programId:savedLoyalty.programId??null,
    locationIds:Array.isArray(savedLoyalty.locationIds)?savedLoyalty.locationIds:[],
    accrualRules:Array.isArray(savedLoyalty.accrualRules)?savedLoyalty.accrualRules:[],
    rewardTiers:Array.isArray(savedLoyalty.rewardTiers)?savedLoyalty.rewardTiers:[],
    terminology:savedLoyalty.terminology??null,
    expirationPolicy:savedLoyalty.expirationPolicy??null,
  };
  const missingPermissions=SQUARE_SCOPES.filter(s=>!permissions.includes(s));
  const webhook=await squareWebhookStatus(tenant,environment);
  return {environment,configured:config.missing.length===0,setupNeeded:config.missing,storageReady,status,
    merchant:row?.merchant_id?{id:row.merchant_id,name:row.merchant_name??row.merchant_id}:null,
    locations:row?.locations??[],selectedLocationIds:selected,permissions,missingPermissions,
    expiresAt:row?.expires_at?.toISOString()??null,lastCheckedAt:row?.last_checked_at?.toISOString()??null,
    error:row?.last_error??null,loyalty:{...loyalty,status:status!=="connected"?"not_checked":missingPermissions.length?"permission_missing":
     !selected.length?"select_locations":loyalty.status==="available"&&selected.some(id=>!loyalty.locationIds.includes(id))?"location_not_in_program":loyalty.status},
     rewardsActive:false as const,generation:row?.generation??0,webhook};
}
export async function beginSquare(tenant:string,owner:string,session:string,environment:SquareEnvironment){
  const c=configured(environment),state=randomBytes(32).toString("base64url");
  await locked(tenant,environment,async(client,row)=>{
    await client.query("DELETE FROM square_oauth_states WHERE (tenant_id=$1 AND environment=$2) OR expires_at<now()",[tenant,environment]);
    await client.query("UPDATE tenant_square_connections SET generation=generation+1,updated_at=now() WHERE tenant_id=$1 AND environment=$2",[tenant,environment]);
    await client.query("INSERT INTO square_oauth_states(state_hash,tenant_id,environment,owner_id,session_hash,generation,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '10 minutes')",
      [hash(state),tenant,environment,owner,hash(session),row.generation+1]);
  });
  const url=new URL(c.base+"/oauth2/authorize");
  for(const [key,value]of Object.entries({client_id:c.appId,scope:SQUARE_SCOPES.join(" "),session:"false",state,redirect_uri:c.redirectUri}))url.searchParams.set(key,value);
  return url.toString();
}
export async function consumeSquareState(tenant:string,owner:string,session:string,environment:SquareEnvironment,state:string){
  if(!/^[A-Za-z0-9_-]{43}$/.test(state))throw new SquareError("invalid_state");
  const result=await pool.query(`UPDATE square_oauth_states s SET consumed_at=now()
    WHERE state_hash=$1 AND s.tenant_id=$2 AND s.owner_id=$3 AND s.session_hash=$4 AND s.environment=$5
      AND consumed_at IS NULL AND expires_at>now()
      AND generation=(SELECT generation FROM tenant_square_connections c WHERE c.tenant_id=s.tenant_id AND c.environment=s.environment)
    RETURNING generation`,[hash(state),tenant,owner,hash(session),environment]);
  if(!result.rowCount)throw new SquareError("invalid_state");
  return Number(result.rows[0].generation);
}
async function persistSnapshot(client:PoolClient,tenant:string,environment:SquareEnvironment,data:Awaited<ReturnType<typeof snapshot>>,selected:string[]){
  const active=new Set(data.locations.filter(l=>l.status==="ACTIVE").map(l=>l.id));
  await client.query(`UPDATE tenant_square_connections SET merchant_name=$3,permissions=$4,locations=$5,loyalty=$6,selected_location_ids=$7,
    last_checked_at=now(),last_error=NULL,updated_at=now() WHERE tenant_id=$1 AND environment=$2`,
    [tenant,environment,data.merchantName,JSON.stringify(data.permissions),JSON.stringify(data.locations),JSON.stringify(data.loyalty),JSON.stringify(selected.filter(id=>active.has(id)))]);
}
export async function completeSquare(tenant:string,owner:string,environment:SquareEnvironment,generation:number,code:string){
  const c=configured(environment);
  await locked(tenant,environment,async(client,row)=>{
    if(row.generation!==generation)throw new SquareError("invalid_state");
    const tokens=await exchange(c,code);
    if(Date.parse(tokens.expires_at)<=Date.now())throw new SquareError("authorization");
    const data=await snapshot(c,tokens.access_token,tokens.merchant_id);
    await client.query(`UPDATE tenant_square_connections SET status='connected',merchant_id=$3,application_id=$4,authorized_by=$5,
      access_ciphertext=$6,refresh_ciphertext=$7,expires_at=$8,token_issued_at=now(),generation=generation+1
      WHERE tenant_id=$1 AND environment=$2`,
      [tenant,environment,tokens.merchant_id,c.appId,owner,encrypt(tokens.access_token,c,tenant,tokens.merchant_id,"access"),
        encrypt(tokens.refresh_token,c,tenant,tokens.merchant_id,"refresh"),tokens.expires_at]);
    await persistSnapshot(client,tenant,environment,data,row.merchant_id===tokens.merchant_id?row.selected_location_ids:[]);
  });
  await forgetSquareReads(environment,tenant);
}
export async function refreshSquare(tenant:string,environment:SquareEnvironment){
  const c=configured(environment);
  // An explicit refresh always re-verifies with Square.
  forgetSellerVerifications(environment,tenant);
  await locked(tenant,environment,async(client,row)=>{
    if(!row.access_ciphertext||!row.refresh_ciphertext||row.status==="disconnected")throw new SquareError("authorization");
    try{
      if(row.application_id!==c.appId)throw new SquareError("authorization");
      let token=decrypt(row.access_ciphertext,c,tenant,row.merchant_id,"access");
      if(!row.expires_at||new Date(row.expires_at).getTime()<Date.now()+7*86400000||!row.token_issued_at||new Date(row.token_issued_at).getTime()<Date.now()-7*86400000){
        const tokens=await renew(c,decrypt(row.refresh_ciphertext,c,tenant,row.merchant_id,"refresh"));
        if(tokens.merchant_id!==row.merchant_id||Date.parse(tokens.expires_at)<=Date.now())throw new SquareError("authorization");
        token=tokens.access_token;
        // Persist rotated credentials before status reads; a read failure must not lose a rotated refresh token.
        await client.query(`UPDATE tenant_square_connections SET access_ciphertext=$3,refresh_ciphertext=$4,expires_at=$5,token_issued_at=now()
          WHERE tenant_id=$1 AND environment=$2`,[tenant,environment,encrypt(token,c,tenant,row.merchant_id,"access"),encrypt(tokens.refresh_token,c,tenant,row.merchant_id,"refresh"),tokens.expires_at]);
      }
      const data=await snapshot(c,token,row.merchant_id);
      await persistSnapshot(client,tenant,environment,data,row.selected_location_ids);
      await client.query("UPDATE tenant_square_connections SET status='connected' WHERE tenant_id=$1 AND environment=$2",[tenant,environment]);
    }catch(e){
      const reason=e instanceof SquareError?e.reason:"storage";
      if(reason==="rate_limited"){
        // A Square rate limit says nothing about the seller's authorization; keep the connection as it is.
        await client.query("UPDATE tenant_square_connections SET last_error=$3,updated_at=now() WHERE tenant_id=$1 AND environment=$2",[tenant,environment,reason]);
        logger.warn({operation:"square_refresh",tenantId:tenant,environment,reason},"Square status refresh deferred by Square rate limit");
        return;
      }
      const invalidate=reason==="authorization";
      await client.query(`UPDATE tenant_square_connections SET status=$3,last_error=$4,last_checked_at=now(),updated_at=now(),
        access_ciphertext=CASE WHEN $5 THEN NULL ELSE access_ciphertext END,refresh_ciphertext=CASE WHEN $5 THEN NULL ELSE refresh_ciphertext END
        WHERE tenant_id=$1 AND environment=$2`,[tenant,environment,invalidate?"needs_reconnect":"error",reason,invalidate]);
      logger.warn({operation:"square_refresh",tenantId:tenant,environment,reason},"Square status refresh did not complete");
    }
  });
  return squareState(tenant,environment);
}
export async function selectSquareLocations(tenant:string,environment:SquareEnvironment,merchantId:string,locationIds:string[],generation:number){
  await locked(tenant,environment,async(client,row)=>{
    if(row.generation!==generation)throw new SquareError("conflict");
    if(row.status!=="connected"||row.merchant_id!==merchantId||new Date(row.expires_at).getTime()<=Date.now())throw new SquareError("invalid_selection");
    if(locationIds.some(id=>!row.locations.some((l:any)=>l.id===id&&l.status==="ACTIVE")))throw new SquareError("invalid_selection");
    await client.query("UPDATE tenant_square_connections SET selected_location_ids=$3,updated_at=now() WHERE tenant_id=$1 AND environment=$2",[tenant,environment,JSON.stringify([...new Set(locationIds)])]);
  });
  return squareState(tenant,environment);
}
export async function disconnectSquare(tenant:string,environment:SquareEnvironment,generation:number){
  await locked(tenant,environment,async(client,row)=>{
    if(row.generation!==generation)throw new SquareError("conflict");
    if(row.merchant_id){
      const c=configured(environment);
      if(row.application_id!==c.appId)throw new SquareError("setup_needed");
      const result=await squareJson(c,"/oauth2/revoke",c.secret,{client_id:c.appId,merchant_id:row.merchant_id},true);
      if(result.success!==true)throw new SquareError("provider");
    }
    await client.query(`UPDATE tenant_square_connections SET generation=generation+1,status='disconnected',merchant_id=NULL,merchant_name=NULL,
      application_id=NULL,access_ciphertext=NULL,refresh_ciphertext=NULL,authorized_by=NULL,expires_at=NULL,token_issued_at=NULL,
      permissions='[]',locations='[]',selected_location_ids='[]',loyalty='{"status":"not_checked","programId":null,"locationIds":[]}',
      last_error=NULL,last_checked_at=now(),updated_at=now() WHERE tenant_id=$1 AND environment=$2`,[tenant,environment]);
    await client.query("DELETE FROM square_oauth_states WHERE tenant_id=$1 AND environment=$2",[tenant,environment]);
  });
  await forgetSquareReads(environment,tenant);
  return squareState(tenant,environment);
}
let renewing=false;
export async function renewSquareConnections(){
  if(renewing)return;renewing=true;
  try{
    const result=await pool.query(`SELECT tenant_id,environment FROM tenant_square_connections WHERE access_ciphertext IS NOT NULL
      AND status IN ('connected','error') AND (expires_at<now()+interval '7 days' OR token_issued_at<now()-interval '7 days'
        OR last_checked_at<now()-interval '1 hour') ORDER BY last_checked_at ASC NULLS FIRST LIMIT 100`);
    for(const row of result.rows)if(!configuration(row.environment).missing.length){
      try{await refreshSquare(row.tenant_id,row.environment);}catch{logger.warn({operation:"square_renewal",environment:row.environment},"Square renewal deferred");}
    }
  }catch(e){if((e as any)?.code!=="42P01")logger.warn({operation:"square_renewal"},"Square renewal unavailable");}
  finally{renewing=false;}
}
