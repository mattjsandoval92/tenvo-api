import {createCipheriv,createDecipheriv,createHash,randomBytes} from "node:crypto";
import {z} from "zod";
import {pool} from "@workspace/db";
import {logger} from "../../lib/logger";

export const environmentSchema=z.enum(["sandbox","production"]);
export type SquareEnvironment=z.infer<typeof environmentSchema>;
export const SQUARE_SCOPES=["CUSTOMERS_READ","CUSTOMERS_WRITE","LOYALTY_READ","LOYALTY_WRITE","MERCHANT_PROFILE_READ","ORDERS_READ","ITEMS_READ"] as const;
export class SquareError extends Error {
  constructor(public reason:"setup_needed"|"invalid_state"|"conflict"|"authorization"|"permissions"|"provider"|"not_found"|"invalid_selection"|"storage"|"ambiguous_customer"|"program_unavailable"|"rate_limited",
    public retryAfterSeconds:number|null=null,
    /** Which kind of Square call failed (never a URL, ID, token or phone). */
    public category:SquareOperationCategory|null=null){super(reason);}
}
export type SquareOperationCategory="oauth_token"|"oauth_token_status"|"oauth_revoke"|"merchant"|"locations"|"loyalty_program"
  |"loyalty_promotions"|"loyalty_account_search"|"loyalty_account_create"|"loyalty_account_read"|"loyalty_events"
  |"loyalty_rewards"|"catalog"|"orders"|"customers"|"other";
/** Maps a Square path to a fixed diagnostic category; IDs in the path are discarded. */
export function squareOperationCategory(path:string,method:"GET"|"POST"):SquareOperationCategory{
  const p=path.split("?")[0];
  if(p==="/oauth2/token")return "oauth_token";
  if(p==="/oauth2/token/status")return "oauth_token_status";
  if(p==="/oauth2/revoke")return "oauth_revoke";
  if(p.startsWith("/v2/merchants/"))return "merchant";
  if(p==="/v2/locations")return "locations";
  if(/^\/v2\/loyalty\/programs\/[^/]+\/promotions$/.test(p))return "loyalty_promotions";
  if(p.startsWith("/v2/loyalty/programs/"))return "loyalty_program";
  if(p==="/v2/loyalty/accounts/search")return "loyalty_account_search";
  if(p==="/v2/loyalty/accounts")return method==="POST"?"loyalty_account_create":"other";
  if(p.startsWith("/v2/loyalty/accounts/"))return "loyalty_account_read";
  if(p==="/v2/loyalty/events/search")return "loyalty_events";
  if(p.startsWith("/v2/loyalty/rewards"))return "loyalty_rewards";
  if(p.startsWith("/v2/catalog/"))return "catalog";
  if(p.startsWith("/v2/orders"))return "orders";
  if(p.startsWith("/v2/customers"))return "customers";
  return "other";
}
/*
 * Square rate limits are per seller authorization. After a 429 every caller using
 * the same access token waits for Square's Retry-After (or a conservative default)
 * instead of issuing more reads. The back-off is also stored in square_rate_limits
 * so every API instance honors it, not only the one that received the 429.
 */
export const SQUARE_DEFAULT_RETRY_AFTER_SECONDS=30;
const SQUARE_MAX_RETRY_AFTER_SECONDS=300;
const rateLimitedUntil=new Map<string,number>();
const cooldownKey=(c:SquareConfig,token:string|undefined)=>token?`${c.environment}:${createHash("sha256").update(token).digest("base64url").slice(0,22)}`:null;
export function parseRetryAfter(value:string|null|undefined,now=Date.now()):number{
  if(value){
    const seconds=/^\d{1,6}$/.test(value.trim())?Number(value.trim()):Math.ceil((Date.parse(value)-now)/1000);
    if(Number.isFinite(seconds))return Math.min(SQUARE_MAX_RETRY_AFTER_SECONDS,Math.max(1,seconds));
  }
  return SQUARE_DEFAULT_RETRY_AFTER_SECONDS;
}
/** `localOnly` simulates another API instance that has not seen this instance's 429. */
export async function resetSquareRateLimitsForTests(options:{localOnly?:boolean}={}){
  rateLimitedUntil.clear();
  if(!options.localOnly)await pool.query("DELETE FROM square_rate_limits").catch(()=>undefined);
}
/*
 * The back-off is shared across API instances through square_rate_limits, keyed
 * the same way as the local map (environment + one-way token digest). Storage
 * problems never block a Square call; the local back-off still applies.
 */
async function sharedCooldownUntil(key:string):Promise<number|undefined>{
  try{
    const row=(await pool.query("SELECT until FROM square_rate_limits WHERE authorization_key=$1 AND until>now()",[key])).rows[0];
    return row?new Date(row.until).getTime():undefined;
  }catch{return undefined;}
}
async function shareCooldown(key:string,environment:SquareEnvironment,until:number){
  await pool.query(`INSERT INTO square_rate_limits(authorization_key,environment,until,updated_at) VALUES($1,$2,$3,now())
    ON CONFLICT(authorization_key) DO UPDATE SET until=GREATEST(square_rate_limits.until,EXCLUDED.until),updated_at=now()`,
    [key,environment,new Date(until)]).catch(()=>undefined);
}
/** Seconds left on this authorization's Square back-off (local or from another instance), or 0. */
export async function squareCooldownSeconds(c:SquareConfig,token:string):Promise<number>{
  const key=cooldownKey(c,token)!;
  let until=rateLimitedUntil.get(key);
  if(until===undefined||until<=Date.now()){
    until=await sharedCooldownUntil(key);
    if(until!==undefined)rateLimitedUntil.set(key,until);
  }
  return until!==undefined&&until>Date.now()?Math.max(1,Math.ceil((until-Date.now())/1000)):0;
}
export function configuration(environment:SquareEnvironment){
  const prefix=`TENVO_SQUARE_${environment.toUpperCase()}`;
  const names={appId:`${prefix}_APPLICATION_ID`,secret:`${prefix}_APPLICATION_SECRET`,key:`${prefix}_TOKEN_ENCRYPTION_KEY`,redirectUri:`${prefix}_REDIRECT_URI`,dashboard:"TENVO_SQUARE_DASHBOARD_URL"};
  const missing=Object.values(names).filter(name=>!process.env[name]);
  const appId=process.env[names.appId]??"",secret=process.env[names.secret]??"",key=process.env[names.key]??"";
  const redirectUri=process.env[names.redirectUri]??"",dashboard=process.env[names.dashboard]??"";
  if(key&&!/^[a-f0-9]{64}$/i.test(key))missing.push(names.key);
  try{
    const callback=new URL(redirectUri),target=new URL(dashboard);
    if(callback.protocol!=="https:"||callback.pathname!==`/api/admin/integrations/square/${environment}/callback`||
      callback.search||callback.hash||callback.username||callback.password)missing.push(names.redirectUri);
    if(target.origin!==callback.origin||!["/admin/","/tenvo-dashboard/"].includes(target.pathname)||
      target.search||target.hash||target.username||target.password)missing.push(names.dashboard);
  }catch{missing.push(names.redirectUri,names.dashboard);}
  return {environment,appId,secret,key,redirectUri,dashboard,missing:[...new Set(missing)],
    base:environment==="sandbox"?"https://connect.squareupsandbox.com":"https://connect.squareup.com"};
}
export type SquareConfig=ReturnType<typeof configuration>;
export function configured(environment:SquareEnvironment){
  const c=configuration(environment);if(c.missing.length)throw new SquareError("setup_needed");return c;
}
export function encrypt(value:string,c:SquareConfig,tenant:string,merchant:string,kind:"access"|"refresh"){
  const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",Buffer.from(c.key,"hex"),iv);
  cipher.setAAD(Buffer.from(`square:${c.environment}:${c.appId}:${tenant}:${merchant}:${kind}`));
  const payload=Buffer.concat([cipher.update(value,"utf8"),cipher.final()]);
  return ["v1",iv.toString("base64url"),cipher.getAuthTag().toString("base64url"),payload.toString("base64url")].join(".");
}
export function decrypt(value:string,c:SquareConfig,tenant:string,merchant:string,kind:"access"|"refresh"){
  try{
    const [v,iv,tag,payload,...extra]=value.split(".");if(v!=="v1"||!iv||!tag||!payload||extra.length)throw Error();
    const cipher=createDecipheriv("aes-256-gcm",Buffer.from(c.key,"hex"),Buffer.from(iv,"base64url"));
    cipher.setAAD(Buffer.from(`square:${c.environment}:${c.appId}:${tenant}:${merchant}:${kind}`));cipher.setAuthTag(Buffer.from(tag,"base64url"));
    return Buffer.concat([cipher.update(Buffer.from(payload,"base64url")),cipher.final()]).toString("utf8");
  }catch{throw new SquareError("authorization");}
}
// Provider errors, URLs, bodies and credentials are never propagated or logged.
export async function squareJson(c:SquareConfig,path:string,token:string|undefined,body?:unknown,clientAuth=false):Promise<any>{
  const method=body===undefined?"GET":"POST";
  const category=squareOperationCategory(path,method);
  const key=cooldownKey(c,token);
  if(key){
    // App-credential (OAuth) back-offs stay local; seller-token back-offs are shared.
    const until=clientAuth?rateLimitedUntil.get(key):undefined;
    const remaining=clientAuth?(until!==undefined&&until>Date.now()?Math.max(1,Math.ceil((until-Date.now())/1000)):0)
      :await squareCooldownSeconds(c,token!);
    if(remaining>0)throw new SquareError("rate_limited",remaining,category);
    rateLimitedUntil.delete(key);
  }
  const fail=(reason:SquareError["reason"],retryAfter:number|null=null)=>{
    // Authorization or scope failures end any reuse of a verification made with this token.
    if((reason==="authorization"||reason==="permissions")&&token&&!clientAuth)forgetSellerVerificationsForToken(c,token);
    return new SquareError(reason,retryAfter,category);
  };
  try{
    const response=await fetch(c.base+path,{method,redirect:"error",signal:AbortSignal.timeout(15000),
      headers:{"Content-Type":"application/json","Square-Version":"2026-09-16",...(token?{Authorization:`${clientAuth?"Client":"Bearer"} ${token}`}:{})},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    let data:any;
    try{data=await response.json();}catch{data=null;}
    const outcome=squareResponseDiagnostics(response.status,response.headers.get("retry-after"),data);
    const codes=outcome.errorCodes;
    // Only an explicit 429 or Square's RATE_LIMITED code is a rate limit. A 5xx (even with
    // Retry-After) is a temporary service failure and never starts a rate-limit backoff.
    if(response.status===429||codes.includes("RATE_LIMITED")){
      const retryAfter=parseRetryAfter(response.headers.get("retry-after"));
      if(key){
        const until=Date.now()+retryAfter*1000;
        rateLimitedUntil.set(key,until);
        if(rateLimitedUntil.size>1000)rateLimitedUntil.delete(rateLimitedUntil.keys().next().value!);
        if(!clientAuth)await shareCooldown(key,c.environment,until);
      }
      logger.warn({operation:"square_provider_call",environment:c.environment,category,reason:"rate_limited",
        retryAfterSeconds:retryAfter,...outcome},"Square rate limited a call; backing off for this seller authorization");
      throw new SquareError("rate_limited",retryAfter,category);
    }
    if(!response.ok||data===null||(Array.isArray(data?.errors)&&data.errors.length)){
      const reason:SquareError["reason"]=response.status===401||codes.some(code=>["ACCESS_TOKEN_EXPIRED","ACCESS_TOKEN_REVOKED","UNAUTHORIZED","INVALID_GRANT"].includes(code))||data?.error==="invalid_grant"?"authorization"
        :response.status===403?"permissions":response.status===404?"not_found":"provider";
      // 404s are expected for optional lookups; everything else is recorded for diagnosis.
      if(reason!=="not_found")logger.warn({operation:"square_provider_call",environment:c.environment,category,reason,...outcome},
        "Square call did not succeed");
      throw fail(reason);
    }
    return data;
  }catch(e){
    if(e instanceof SquareError){if(!e.category)e.category=category;throw e;}
    throw fail("provider");
  }
}

const SQUARE_ERROR_TOKEN=/^[A-Z][A-Z0-9_]{0,63}$/;
/**
 * Safe, fixed-vocabulary facts about a Square response: the HTTP status, Square's
 * enumerated error codes and categories, and whether Retry-After was sent. Error
 * details, fields, URLs, IDs and bodies are never included.
 */
export function squareResponseDiagnostics(httpStatus:number,retryAfter:string|null,data:any){
  const errors:any[]=Array.isArray(data?.errors)?data.errors.slice(0,5):[];
  const pick=(key:string)=>[...new Set(errors.map(e=>e?.[key]).filter((v):v is string=>typeof v==="string"&&SQUARE_ERROR_TOKEN.test(v)))];
  return {httpStatus,errorCodes:pick("code"),errorCategories:pick("category"),retryAfterHeader:retryAfter!==null,bodyReadable:data!==null};
}

/*
 * Reuse of a recent successful seller verification (token status, merchant,
 * locations, loyalty program). Closely spaced balance reads, enrollment steps
 * and webhook-triggered refetches otherwise each repeat Square's token-status
 * check, which Square rate limits tightly.
 *
 * - Entries are keyed by environment, restaurant, merchant, authorization
 *   generation, application and a digest of the exact access token, so a
 *   reconnect, renewal, merchant swap or another restaurant never reuses one.
 * - Only successful verifications are kept, for at most SELLER_VERIFICATION_TTL_MS.
 * - Concurrent checks for the same authorization share one Square round trip.
 * - Any authorization or permission failure on the token drops its entries; a
 *   reconnect, refresh or disconnect drops every entry for that restaurant.
 * - Callers still re-check the restaurant's stored connection (status, merchant,
 *   generation, selected locations) and member eligibility on every request.
 */
export const SELLER_VERIFICATION_TTL_MS=60_000;
type SellerVerification=Awaited<ReturnType<typeof snapshot>>;
const verifications=new Map<string,{value?:SellerVerification;expiresAt?:number;inflight?:Promise<SellerVerification>}>();
const tokenDigest=(token:string)=>createHash("sha256").update(token).digest("base64url").slice(0,22);
const verificationKey=(c:SquareConfig,scope:{tenantId:string;merchantId:string;generation:number},token:string)=>
  `${c.environment}|${scope.tenantId}|${scope.merchantId}|${scope.generation}|${c.appId}|${tokenDigest(token)}`;
export function forgetSellerVerifications(environment:SquareEnvironment,tenantId:string){
  for(const key of [...verifications.keys()])if(key.startsWith(`${environment}|${tenantId}|`))verifications.delete(key);
}
function forgetSellerVerificationsForToken(c:SquareConfig,token:string){
  const suffix=`|${tokenDigest(token)}`;
  for(const key of [...verifications.keys()])if(key.startsWith(`${c.environment}|`)&&key.endsWith(suffix))verifications.delete(key);
}
export function resetSellerVerificationsForTests(){verifications.clear();}
export async function verifiedSeller(c:SquareConfig,token:string,scope:{tenantId:string;merchantId:string;generation:number}):Promise<{value:SellerVerification;reused:boolean}>{
  const key=verificationKey(c,scope,token);
  const entry=verifications.get(key);
  if(entry?.value&&entry.expiresAt!==undefined&&Date.now()<entry.expiresAt)return {value:entry.value,reused:true};
  if(entry?.inflight)return {value:await entry.inflight,reused:true};
  const inflight=snapshot(c,token,scope.merchantId);
  verifications.set(key,{inflight});
  if(verifications.size>500)verifications.delete(verifications.keys().next().value!);
  try{
    const value=await inflight;
    // Kept only if nothing invalidated this authorization while the check ran.
    if(verifications.get(key)?.inflight===inflight)verifications.set(key,{value,expiresAt:Date.now()+SELLER_VERIFICATION_TTL_MS});
    return {value,reused:false};
  }catch(e){
    if(verifications.get(key)?.inflight===inflight)verifications.delete(key);
    throw e;
  }
}
const tokenSchema=z.object({access_token:z.string().min(1),refresh_token:z.string().min(1),merchant_id:z.string().min(1),expires_at:z.string().datetime({offset:true})});
export async function exchange(c:SquareConfig,code:string){
  const result=tokenSchema.safeParse(await squareJson(c,"/oauth2/token",undefined,{client_id:c.appId,client_secret:c.secret,grant_type:"authorization_code",code,redirect_uri:c.redirectUri}));
  if(!result.success)throw new SquareError("provider");return result.data;
}
export async function renew(c:SquareConfig,refreshToken:string){
  const result=tokenSchema.safeParse(await squareJson(c,"/oauth2/token",undefined,{client_id:c.appId,client_secret:c.secret,grant_type:"refresh_token",refresh_token:refreshToken}));
  if(!result.success)throw new SquareError("provider");return result.data;
}
export async function snapshot(c:SquareConfig,token:string,merchantId:string){
  const status=await squareJson(c,"/oauth2/token/status",token,{});
  if(status.client_id!==c.appId||status.merchant_id!==merchantId||!Array.isArray(status.scopes))throw new SquareError("authorization");
  // Never retain a token with payment/order/catalog-write privileges.
  if(status.scopes.some((scope:string)=>!(SQUARE_SCOPES as readonly string[]).includes(scope)))throw new SquareError("permissions");
  const merchant=(await squareJson(c,`/v2/merchants/${encodeURIComponent(merchantId)}`,token)).merchant;
  if(!merchant||merchant.id!==merchantId)throw new SquareError("authorization");
  const locationResult=await squareJson(c,"/v2/locations",token);
  const locations=z.array(z.object({id:z.string(),name:z.string().optional(),status:z.string(),merchant_id:z.string().optional()})).safeParse(locationResult.locations??[]);
  if(!locations.success||locations.data.some(l=>l.merchant_id&&l.merchant_id!==merchantId))throw new SquareError("provider");
  let loyalty:{status:string;programId:string|null;locationIds:string[];accrualRules:unknown[];rewardTiers:unknown[];terminology:unknown;expirationPolicy:unknown}={
    status:"permission_missing",programId:null,locationIds:[],accrualRules:[],rewardTiers:[],terminology:null,expirationPolicy:null,
  };
  if(status.scopes.includes("LOYALTY_READ")){
    try{
      const {program}=await squareJson(c,"/v2/loyalty/programs/main",token);
      if(!program?.id)throw new SquareError("provider");
      loyalty={
        status:program.status==="ACTIVE"?"available":"inactive",
        programId:program.id,
        locationIds:Array.isArray(program.location_ids)?program.location_ids.filter((id:any)=>typeof id==="string"):[],
        accrualRules:Array.isArray(program.accrual_rules)?program.accrual_rules.map((rule:any)=>({
          accrualType:rule.accrual_type??null,points:rule.points??null,
          visitData:rule.visit_data?{
            minimumAmountMoney:rule.visit_data.minimum_amount_money??null,
            taxMode:rule.visit_data.tax_mode??null,
          }:null,
          spendData:rule.spend_data?{
            amountMoney:rule.spend_data.amount_money??null,
            taxMode:rule.spend_data.tax_mode??null,
            excludedCategoryIds:Array.isArray(rule.spend_data.excluded_category_ids)?rule.spend_data.excluded_category_ids:[],
            excludedItemVariationIds:Array.isArray(rule.spend_data.excluded_item_variation_ids)?rule.spend_data.excluded_item_variation_ids:[],
          }:null,
          itemVariationData:rule.item_variation_data?{
            itemVariationId:rule.item_variation_data.item_variation_id??null,
          }:null,
          categoryData:rule.category_data?{
            categoryId:rule.category_data.category_id??null,
          }:null,
        })):[],
        rewardTiers:Array.isArray(program.reward_tiers)?program.reward_tiers.map((tier:any)=>({
          id:tier.id??null,name:tier.name??null,points:tier.points??null,
          pricingRuleReference:tier.pricing_rule_reference?{
            objectId:tier.pricing_rule_reference.object_id??null,
            catalogVersion:tier.pricing_rule_reference.catalog_version??null,
          }:null,
          legacyDefinition:tier.definition?{
            discountType:tier.definition.discount_type??null,
            percentageDiscount:tier.definition.percentage_discount??null,
            fixedDiscountMoney:tier.definition.fixed_discount_money??null,
          }:null,
        })):[],
        terminology:program.terminology?{
          one:program.terminology.one??null,
          other:program.terminology.other??null,
        }:null,
        expirationPolicy:typeof program.expiration_policy==="string"?program.expiration_policy:null,
      };
    }catch(e){
      if(e instanceof SquareError&&e.reason==="not_found")loyalty={
        status:"no_program",programId:null,locationIds:[],accrualRules:[],rewardTiers:[],terminology:null,expirationPolicy:null,
      };
      else if(e instanceof SquareError&&e.reason==="permissions")loyalty={
        status:"permission_missing",programId:null,locationIds:[],accrualRules:[],rewardTiers:[],terminology:null,expirationPolicy:null,
      };
      else throw e;
    }
  }
  return {merchantName:typeof merchant.business_name==="string"?merchant.business_name:merchantId,
    permissions:status.scopes as string[],locations:locations.data.map(l=>({id:l.id,name:l.name??l.id,status:l.status})),loyalty};
}
