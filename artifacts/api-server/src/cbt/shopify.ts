import {createHmac,randomUUID,timingSafeEqual} from "node:crypto";
import {pool} from "@workspace/db";
import {z} from "zod";
import {audit,authorize,fail,owner,transaction,uuid,type Actor} from "./core";

export type Product={id:string;title:string;variants:{id:string;title:string;available:boolean;price:string;currency:string}[]};
export type StoreAdapter={
  domain:string; products:()=>Promise<Product[]>;
  cart:(lines:{variantId:string;quantity:number}[])=>Promise<{id:string;checkoutUrl:string}>;
  verifyWebhook:(body:Buffer,signature:string)=>boolean;
};
// No connector or token is fetched globally. Live authorization is intentionally unavailable.
// Tests inject independent tenant adapters; the default runtime is honestly disconnected.
const adapters=new Map<string,StoreAdapter>();
export async function installMock(a:Actor,adapter:StoreAdapter){
  await authorize(a.tenantId,"store");owner(a);
  if(process.env.CBT_SHOPIFY_MOCK!=="true")fail(409,"Mock authorization is disabled");
  if(!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(adapter.domain))fail(400,"Invalid permanent store domain");
  await transaction(async c=>{
    await c.query(`INSERT INTO cbt_stores(tenant_id,domain,status,generation) VALUES($1,$2,'mock_connected',1)
      ON CONFLICT(tenant_id) DO UPDATE SET domain=$2,status='mock_connected',generation=cbt_stores.generation+1,displayed_products='[]'`,[a.tenantId,adapter.domain]);
    await c.query("DELETE FROM cbt_carts WHERE tenant_id=$1",[a.tenantId]);
    await audit(c,a,"shopify.mock_authorized",adapter.domain);
  });
  adapters.set(a.tenantId,adapter);
}
export async function storeStatus(a:Actor){
  await authorize(a.tenantId,"store");
  const row=(await pool.query("SELECT website,domain,status,generation,displayed_products FROM cbt_stores WHERE tenant_id=$1",[a.tenantId])).rows[0];
  return {...(row??{website:"wewantcoldbeer.com",domain:null,status:"disconnected",displayed_products:[]}),
    authorizationAvailable:false,message:"Permanent myshopify domain and per-business store authorization pending. No live checkout has been tested."};
}
export async function disconnect(a:Actor,revoked=false){
  await authorize(a.tenantId,"store");owner(a);
  await transaction(async c=>{
    await c.query(`INSERT INTO cbt_stores(tenant_id,status) VALUES($1,$2)
      ON CONFLICT(tenant_id) DO UPDATE SET status=$2,domain=NULL,generation=cbt_stores.generation+1,displayed_products='[]'`,[a.tenantId,revoked?"revoked":"disconnected"]);
    await c.query("DELETE FROM cbt_carts WHERE tenant_id=$1",[a.tenantId]);
    await audit(c,a,revoked?"shopify.revoked":"shopify.disconnected",a.tenantId);
  });
  adapters.delete(a.tenantId);return storeStatus(a);
}
async function connected(a:Actor){
  const status=await storeStatus(a);const adapter=adapters.get(a.tenantId);
  if(status.status!=="mock_connected"||!adapter||status.domain!==adapter.domain)fail(409,"Shopify is disconnected; merchant authorization is required");
  return {status,adapter:adapter!};
}
export async function products(a:Actor,management=false){
  if(management)owner(a);
  const {status,adapter}=await connected(a);const all=await adapter.products();
  return {items:management?all:all.filter(p=>status.displayed_products.includes(p.id)),mock:true};
}
export async function selectProducts(a:Actor,input:unknown){
  await authorize(a.tenantId,"store");owner(a);const ids=z.array(z.string().min(1).max(200)).max(100).parse(input);
  const {adapter}=await connected(a);const all=await adapter.products();
  if(ids.some(id=>!all.some(p=>p.id===id)))fail(400,"Product does not belong to this store");
  await transaction(async c=>{
    await c.query("UPDATE cbt_stores SET displayed_products=$2 WHERE tenant_id=$1",[a.tenantId,JSON.stringify([...new Set(ids)])]);
    await audit(c,a,"shopify.products_selected",a.tenantId,{ids});
  });return products(a);
}
const linesInput=z.array(z.object({variantId:z.string().min(1).max(200),quantity:z.number().int().min(1).max(20)}).strict()).min(1).max(30);
export async function createCart(a:Actor,input:unknown){
  await authorize(a.tenantId,"store");if(a.role!=="member")fail(403,"Member access required");const lines=linesInput.parse(input);
  const {status,adapter}=await connected(a);const catalog=await products(a);
  for(const line of lines)if(!catalog.items.some(p=>p.variants.some(v=>v.id===line.variantId&&v.available)))fail(409,"Variant is unavailable or not selected for this business");
  const cart=await adapter.cart(lines);
  const checkout=new URL(cart.checkoutUrl);
  if(checkout.protocol!=="https:"||checkout.hostname!==adapter.domain||checkout.username||checkout.password)fail(502,"Invalid checkout destination");
  const id=randomUUID();
  await transaction(async c=>{
    const current=(await c.query("SELECT status,generation FROM cbt_stores WHERE tenant_id=$1 FOR UPDATE",[a.tenantId])).rows[0];
    if(current.status!=="mock_connected"||current.generation!==status.generation)fail(409,"Connection changed; retry after connecting");
    await c.query("INSERT INTO cbt_carts(tenant_id,id,member_id,generation,provider_id,checkout_url,lines) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [a.tenantId,id,a.id,status.generation,cart.id,cart.checkoutUrl,JSON.stringify(lines)]);
  });return {id,mock:true};
}
export async function checkout(a:Actor,id:string){
  await authorize(a.tenantId,"store");uuid.parse(id);if(a.role!=="member")fail(403,"Member access required");
  const {status}=await connected(a);
  const cart=(await pool.query("SELECT * FROM cbt_carts WHERE tenant_id=$1 AND id=$2 AND member_id=$3 AND generation=$4",[a.tenantId,id,a.id,status.generation])).rows[0];
  if(!cart)fail(404,"Cart not found");
  const catalog=await products(a);
  if(cart.lines.some((line:{variantId:string})=>!catalog.items.some(p=>p.variants.some(v=>v.id===line.variantId&&v.available))))fail(409,"Cart contains unavailable products");
  return {checkoutUrl:cart.checkout_url,mock:true,warning:"Synthetic mock checkout only; not a live Shopify checkout"};
}
export async function webhook(tenantId:string,domain:string,topic:string,body:Buffer,signature:string){
  await authorize(tenantId,"store");
  const a:Actor={tenantId,id:tenantId,role:"owner"};const {adapter}=await connected(a);
  if(adapter.domain!==domain||!adapter.verifyWebhook(body,signature))fail(401,"Invalid store webhook");
  if(topic!=="app/uninstalled")fail(400,"Unsupported webhook topic");
  await disconnect(a,true);return {received:true};
}
export function syntheticAdapter(domain="cbt-synthetic.myshopify.com",key="synthetic-webhook-only"):StoreAdapter{
  return {domain,products:async()=>[{id:"synthetic-mug",title:"Synthetic test mug",variants:[
    {id:"synthetic-mug-blue",title:"Blue",available:true,price:"10.00",currency:"USD"},
    {id:"synthetic-mug-sold-out",title:"Sold out",available:false,price:"10.00",currency:"USD"}]}],
    cart:async()=>({id:randomUUID(),checkoutUrl:`https://${domain}/checkouts/synthetic-not-payable`}),
    verifyWebhook:(body,signature)=>{
      const expected=createHmac("sha256",key).update(body).digest(),actual=Buffer.from(signature,"base64");
      return expected.length===actual.length&&timingSafeEqual(expected,actual);
    }};
}
