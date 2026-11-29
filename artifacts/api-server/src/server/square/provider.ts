import {createCipheriv,createDecipheriv,createHash,randomBytes} from "node:crypto";
import {z} from "zod";

export const environmentSchema=z.enum(["sandbox","production"]);
export type SquareEnvironment=z.infer<typeof environmentSchema>;
export const SQUARE_SCOPES=["CUSTOMERS_READ","CUSTOMERS_WRITE","LOYALTY_READ","LOYALTY_WRITE","MERCHANT_PROFILE_READ","ORDERS_READ","ITEMS_READ"] as const;
export class SquareError extends Error {
  constructor(public reason:"setup_needed"|"invalid_state"|"conflict"|"authorization"|"permissions"|"provider"|"not_found"|"invalid_selection"|"storage"|"ambiguous_customer"|"program_unavailable"|"rate_limited",
    public retryAfterSeconds:number|null=null){super(reason);}
}
/*
 * Square rate limits are per seller authorization. After a 429 every caller using
 * the same access token waits for Square's Retry-After (or a conservative default)
 * instead of issuing more reads. Process-local by design; each instance backs off
 * on its own first 429.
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
export function resetSquareRateLimitsForTests(){rateLimitedUntil.clear();}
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
  const key=cooldownKey(c,token);
  const until=key?rateLimitedUntil.get(key):undefined;
  if(key&&until!==undefined){
    if(until>Date.now())throw new SquareError("rate_limited",Math.max(1,Math.ceil((until-Date.now())/1000)));
    rateLimitedUntil.delete(key);
  }
  try{
    const response=await fetch(c.base+path,{method:body===undefined?"GET":"POST",redirect:"error",signal:AbortSignal.timeout(15000),
      headers:{"Content-Type":"application/json","Square-Version":"2026-09-16",...(token?{Authorization:`${clientAuth?"Client":"Bearer"} ${token}`}:{})},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    const limited=()=>{
      const retryAfter=parseRetryAfter(response.headers.get("retry-after"));
      if(key){
        rateLimitedUntil.set(key,Date.now()+retryAfter*1000);
        if(rateLimitedUntil.size>1000)rateLimitedUntil.delete(rateLimitedUntil.keys().next().value!);
      }
      return new SquareError("rate_limited",retryAfter);
    };
    if(response.status===429||(response.status===503&&response.headers.get("retry-after")))throw limited();
    const data=await response.json() as any;
    if(Array.isArray(data?.errors)&&data.errors.some((e:any)=>e?.code==="RATE_LIMITED"))throw limited();
    if(!response.ok||data.errors?.length){
      if(response.status===401||data.errors?.some((e:any)=>["ACCESS_TOKEN_EXPIRED","ACCESS_TOKEN_REVOKED","UNAUTHORIZED","INVALID_GRANT"].includes(e.code))||data.error==="invalid_grant")throw new SquareError("authorization");
      if(response.status===403)throw new SquareError("permissions");
      if(response.status===404)throw new SquareError("not_found");
      throw new SquareError("provider");
    }
    return data;
  }catch(e){if(e instanceof SquareError)throw e;throw new SquareError("provider");}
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
