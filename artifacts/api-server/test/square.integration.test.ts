import {randomUUID} from "node:crypto";
import {createHmac,randomBytes} from "node:crypto";
import {EventEmitter} from "node:events";
import {afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi} from "vitest";
import request from "supertest";
import {pool} from "@workspace/db";
import app from "../src/app";
import {seedSynthetic} from "../src/cbt/synthetic";
import {baseUrls} from "../src/config/base-urls";
import {beginSquare,completeSquare,consumeSquareState,disconnectSquare,refreshSquare,renewSquareConnections,selectSquareLocations,squareState} from "../src/server/square/connections";
import {resetSellerVerificationsForTests,resetSquareRateLimitsForTests,SELLER_VERIFICATION_TTL_MS,SQUARE_SCOPES} from "../src/server/square/provider";
import {clearBalanceSnapshotsForTests} from "../src/server/square/balance-store";
import {clearSquareReadCachesForTests} from "../src/server/square/read-cache";
const clearMemberSnapshotCacheForTests=async()=>{clearSquareReadCachesForTests();await clearBalanceSnapshotsForTests();};
import {tokenHash} from "../src/server/member-auth";
import {
  latestSquareWebhookCursor,
  readSquareLoyaltyUpdates,
  verifySquareLoyaltyChannelToken,
} from "../src/server/square/webhooks";

describe.runIf(process.env.SQUARE_TEST_DATABASE==="true")("Square isolated seller authorization",()=>{
  let f:Awaited<ReturnType<typeof seedSynthetic>>,otherTenant:string;
  let owner:ReturnType<typeof request.agent>,worker:ReturnType<typeof request.agent>,manager:ReturnType<typeof request.agent>,otherOwner:ReturnType<typeof request.agent>,platform:ReturnType<typeof request.agent>;
  const origin=new URL(baseUrls.admin).origin,route="/api/admin/integrations/square/sandbox";
  let rateLimitPath="",rateLimitRetryAfter:string|null="12",unavailablePath="",rateLimitOnce=false,searchDelayMs=0;
  // Synthetic Square Loyalty enrollment state (never a real seller).
  type CreateMode="ok"|"error_no_create"|"error_after_create"|"cashier_race"|"mismatch"|"slow";
  let createMode:CreateMode="ok",createBodies:any[]=[],createdAccounts=new Map<string,any>(),searchProgramOverride:string|null=null;
  const createdById=(id:string)=>[...createdAccounts.values()].find(a=>a.id===id);
  let merchant="merchant-synthetic",scopes:string[],failPath="",failStatus=500,renewCalls=0,revokeCalls=0,appId="synthetic-sandbox-app",ambiguousPhone=false,squareBalance=420;
  const expiry=()=>new Date(Date.now()+30*86400000).toISOString();
  const mockFetch=vi.fn(async(input:any,init:any)=>{
    const url=new URL(String(input));
    if(url.pathname===rateLimitPath){
      if(rateLimitOnce){rateLimitPath="";rateLimitOnce=false;}
      return new Response(JSON.stringify({errors:[{category:"RATE_LIMIT_ERROR",code:"RATE_LIMITED",detail:"DO_NOT_EXPOSE_PROVIDER_DETAIL"}]}),
        {status:429,headers:rateLimitRetryAfter===null?{}:{"Retry-After":rateLimitRetryAfter}});
    }
    if(url.pathname==="/v2/loyalty/accounts/search"&&searchDelayMs)await new Promise(r=>setTimeout(r,searchDelayMs));
    if(url.pathname===unavailablePath)return new Response(JSON.stringify({errors:[{category:"API_ERROR",code:"SERVICE_UNAVAILABLE",detail:"DO_NOT_EXPOSE +15555550123"}]}),
      {status:503,headers:{"Retry-After":"20"}});
    if(url.pathname===failPath)return new Response(JSON.stringify({errors:[{code:failStatus===401?"ACCESS_TOKEN_REVOKED":"INTERNAL_SERVER_ERROR",detail:"DO_NOT_EXPOSE_PROVIDER_DETAIL"}]}),{status:failStatus});
    let data:any;
    if(url.pathname==="/oauth2/token"){
      const body=JSON.parse(init.body);if(body.grant_type==="refresh_token")renewCalls++;
      data={access_token:"synthetic-access-"+renewCalls,refresh_token:"synthetic-refresh-"+renewCalls,merchant_id:merchant,expires_at:expiry()};
    }else if(url.pathname==="/oauth2/token/status")data={merchant_id:merchant,client_id:appId,scopes,expires_at:expiry()};
    else if(url.pathname.startsWith("/v2/merchants/"))data={merchant:{id:merchant,business_name:"Synthetic seller"}};
    else if(url.pathname==="/v2/locations")data={locations:[{id:"active-a",name:"Synthetic North",status:"ACTIVE",merchant_id:merchant},{id:"active-b",name:"Synthetic South",status:"ACTIVE",merchant_id:merchant},{id:"inactive",name:"Closed",status:"INACTIVE",merchant_id:merchant}]};
    else if(url.pathname==="/v2/loyalty/programs/main")data={program:{
      id:"synthetic-program",status:"ACTIVE",location_ids:["active-a"],
      accrual_rules:[{accrual_type:"SPEND",points:1,spend_data:{amount_money:{amount:1000,currency:"USD"}}}],
      reward_tiers:[{id:"tier-100",name:"$5 Off",points:100,pricing_rule_reference:{object_id:"pricing-1",catalog_version:2}}],
      expiration_policy:"NEVER",
    }};
    else if(url.pathname==="/v2/loyalty/programs/synthetic-program/promotions")data={loyalty_promotions:[{
      id:`promotion-${url.searchParams.get("status")}`,name:"Synthetic Double Points",
      status:url.searchParams.get("status"),incentive:{points:2},available_time:{start_at:"2026-11-01T00:00:00Z"},
    }]};
    else if(url.pathname==="/v2/loyalty/accounts/search"){
      const phone=JSON.parse(init.body).query.mappings[0].phone_number;
      const matches=phone==="+15555550123"?[
        {id:"account-one",program_id:searchProgramOverride??"synthetic-program",customer_id:"customer-one",mapping:{phone_number:phone},
          balance:squareBalance,lifetime_points:800,expiring_point_deadlines:[{expires_at:"2027-01-01T00:00:00Z",points:25}]},
        ...(ambiguousPhone?[{id:"account-two",program_id:"synthetic-program",mapping:{phone_number:phone},balance:5}]:[]),
      ]:createdAccounts.has(phone)?[{...createdAccounts.get(phone),program_id:searchProgramOverride??"synthetic-program"}]:[];
      // Square omits empty arrays.
      data=matches.length?{loyalty_accounts:matches}:{};
    }
    else if(url.pathname==="/v2/loyalty/accounts"&&init?.method==="POST"){
      const body=JSON.parse(init.body);createBodies.push(body);
      const phone=body.loyalty_account?.mapping?.phone_number;
      const prior=[...createdAccounts.values()].find(a=>a.idempotencyKey===body.idempotency_key);
      if(createdAccounts.has(phone)&&!prior)
        return new Response(JSON.stringify({errors:[{code:"BAD_REQUEST",detail:"DO_NOT_EXPOSE_PROVIDER_DETAIL"}]}),{status:400});
      const account=prior??{id:"created-"+createdAccounts.size+"-"+phone.slice(-4),program_id:body.loyalty_account.program_id,
        mapping:{phone_number:phone},balance:0,lifetime_points:0,idempotencyKey:body.idempotency_key};
      if(createMode==="slow")await new Promise(r=>setTimeout(r,150));
      if(createMode==="error_no_create")return new Response(JSON.stringify({errors:[{code:"INTERNAL_SERVER_ERROR"}]}),{status:500});
      if(createMode==="cashier_race"){
        createdAccounts.set(phone,{...account,id:"cashier-"+phone.slice(-4),idempotencyKey:null});
        return new Response(JSON.stringify({errors:[{code:"BAD_REQUEST"}]}),{status:400});
      }
      createdAccounts.set(phone,account);
      if(createMode==="error_after_create")throw new TypeError("synthetic network timeout");
      const {idempotencyKey:_key,...visible}=account;
      data={loyalty_account:createMode==="mismatch"?{...visible,program_id:"another-restaurant-program"}:visible};
    }
    else if(url.pathname.startsWith("/v2/loyalty/accounts/created-")||url.pathname.startsWith("/v2/loyalty/accounts/cashier-")){
      const account=createdById(decodeURIComponent(url.pathname.split("/").pop()!));
      if(!account)return new Response(JSON.stringify({errors:[{code:"NOT_FOUND"}]}),{status:404});
      const {idempotencyKey:_key,...visible}=account;
      data={loyalty_account:visible};
    }
    else if(url.pathname==="/v2/loyalty/accounts/account-one")data={loyalty_account:{
      id:"account-one",program_id:"synthetic-program",customer_id:"customer-one",
      mapping:{phone_number:"+15555550123"},balance:squareBalance,lifetime_points:800,
      expiring_point_deadlines:[{expires_at:"2027-01-01T00:00:00Z",points:25}],
    }};
    else if(url.pathname==="/v2/customers/customer-one")data={customer:{id:"customer-one",first_name:"Sample",last_name:"Customer"}};
    else if(url.pathname==="/v2/loyalty/events/search"){
      const accountFilter=JSON.parse(init.body).query.filter.loyalty_account_filter.loyalty_account_id;
      data={events:accountFilter==="account-one"?[
        {id:"event-earn",type:"ACCUMULATE_POINTS",loyalty_account_id:"account-one",location_id:"active-a",created_at:"2026-11-18T12:00:00Z",accumulate_points:{points:25,order_id:"order-one"}},
        {id:"event-earn",type:"ACCUMULATE_POINTS",loyalty_account_id:"account-one",location_id:"active-a",created_at:"2026-11-18T12:00:00Z",accumulate_points:{points:25,order_id:"order-one"}},
        {id:"event-other-location",type:"REDEEM_REWARD",loyalty_account_id:"account-one",location_id:"active-b",created_at:"2026-11-18T11:00:00Z",redeem_reward:{reward_id:"reward-one"}},
        {id:"event-other-account",type:"ACCUMULATE_POINTS",loyalty_account_id:"account-two",location_id:"active-a",created_at:"2026-11-18T10:00:00Z",accumulate_points:{points:500}},
      ]:[]};
    }
    else if(url.pathname==="/v2/loyalty/rewards/search"){
      const accountId=JSON.parse(init.body).query.loyalty_account_id;
      data={rewards:accountId==="account-one"?[
        {id:"reward-one",loyalty_account_id:"account-one",reward_tier_id:"tier-100",points:100,status:"ISSUED",created_at:"2026-11-18T12:00:00Z"},
        {id:"reward-other-account",loyalty_account_id:"account-two",reward_tier_id:"tier-100",points:100,status:"ISSUED"},
      ]:[]};
    }
    else if(url.pathname==="/v2/orders/order-one")data={order:{
      id:"order-one",customer_id:"customer-one",location_id:"active-a",created_at:"2026-11-18T12:00:00Z",
      state:"COMPLETED",total_money:{amount:2500,currency:"USD"},
      line_items:[{name:"Burger",quantity:"1",total_money:{amount:2500,currency:"USD"}}],
    }};
    else if(url.pathname==="/v2/catalog/object/pricing-1")data={object:{
      id:"pricing-1",pricing_rule_data:{discount_id:"discount-1",match_products_id:"product-set"},
    },related_objects:[
      {id:"discount-1",discount_data:{discount_type:"FIXED_PERCENTAGE",percentage:"10"}},
      {id:"product-set",product_set_data:{all_products:true}},
    ]};
    else if(url.pathname==="/oauth2/revoke"){revokeCalls++;data={success:true};}
    else throw Error("Unexpected mocked endpoint");
    return new Response(JSON.stringify(data));
  });
  async function start(agent=owner){
    const result=await agent.post(route+"/connect").set("Origin",origin).send({}).expect(200);
    return new URL(result.body.authorizationUrl).searchParams.get("state")!;
  }
  async function connect(){
    const state=await start();
    const result=await owner.get(route+"/callback").query({state,code:"synthetic-code"}).expect(303);
    expect(result.headers.location).toContain("square=connected");
    return squareState(f.tenant,"sandbox");
  }
  async function connectProduction(){
    appId="synthetic-production-app";
    const productionRoute="/api/admin/integrations/square/production";
    const started=await owner.post(productionRoute+"/connect").set("Origin",origin).send({}).expect(200);
    const state=new URL(started.body.authorizationUrl).searchParams.get("state")!;
    await owner.get(productionRoute+"/callback").query({state,code:"synthetic-production-code"}).expect(303);
    return squareState(f.tenant,"production");
  }
  function lookup(agent=owner,memberId=f.members[0].id){
    return agent.post(route+"/loyalty/lookup").set("Origin",origin).send({memberId});
  }
  function loyaltyEvent(eventId:string,createdAt:string,kind:"ACCUMULATE_POINTS"|"REDEEM_REWARD"|"ADJUST_POINTS"="ACCUMULATE_POINTS",accountId="account-one"){
    const payload=kind==="ACCUMULATE_POINTS"?{accumulate_points:{points:25,order_id:"synthetic-order"}}
      :kind==="REDEEM_REWARD"?{redeem_reward:{reward_id:"synthetic-reward",order_id:"synthetic-order"}}
        :{adjust_points:{points:-25}};
    return {merchant_id:merchant,event_id:eventId,type:"loyalty.event.created",created_at:createdAt,
      data:{object:{loyalty_event:{id:`loyalty-${eventId}`,loyalty_account_id:accountId,type:kind,...payload}}}};
  }
  function signedNotification(body:unknown,environment:"sandbox"|"production"="sandbox",signatureOverride?:string){
    const raw=JSON.stringify(body);
    const url=`${origin}/api/webhooks/square/${environment}`;
    const key=`synthetic-${environment}-webhook-key`;
    const signature=signatureOverride??createHmac("sha256",key).update(url,"utf8").update(raw).digest("base64");
    return request(app).post(`/api/webhooks/square/${environment}`)
      .set("Content-Type","application/json")
      .set("square-environment",environment==="sandbox"?"Sandbox":"Production")
      .set("x-square-hmacsha256-signature",signature).send(raw);
  }
  beforeAll(async()=>{
    expect((await pool.query("SELECT current_database() AS name")).rows[0].name).toMatch(/^tenvo_cbt_test_[a-f0-9]{32}$/);
    f=await seedSynthetic();
    otherTenant=(await pool.query("INSERT INTO tenants(slug,name,operating_mode) VALUES($1,'Synthetic second restaurant','club') RETURNING id",["square-other-"+randomUUID()])).rows[0].id;
    const hash=(await pool.query("SELECT password_hash FROM staff_users WHERE id=$1",[f.owner.id])).rows[0].password_hash;
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      ($1,'square-manager@example.test','Synthetic manager','manager',$3),
      ($2,'square-other@example.test','Synthetic other owner','owner',$3),
      (NULL,'square-platform@example.test','Synthetic platform','platform_admin',$3)`,[f.tenant,otherTenant,hash]);
    owner=request.agent(app);worker=request.agent(app);manager=request.agent(app);otherOwner=request.agent(app);platform=request.agent(app);
    for(const [agent,email]of [[owner,"cbt-owner@example.test"],[worker,"cbt-staff@example.test"],[manager,"square-manager@example.test"],[otherOwner,"square-other@example.test"],[platform,"square-platform@example.test"]] as const)
      await agent.post("/api/staff/login").send({email,password:"Synthetic-Cold-Beer-Only-2026"}).expect(200);
  });
  beforeEach(async()=>{
    createMode="ok";createBodies=[];createdAccounts=new Map();searchProgramOverride=null;
    await pool.query("TRUNCATE square_loyalty_enrollments,square_loyalty_pilot_members,square_loyalty_pilots,square_webhook_events,square_oauth_states,tenant_square_connections");
    await pool.query("UPDATE members SET phone=$1,phone_verified_at=now() WHERE id=$2",["+15555550123",f.members[0].id]);
    scopes=[...SQUARE_SCOPES];merchant="merchant-synthetic";failPath="";failStatus=500;renewCalls=0;revokeCalls=0;appId="synthetic-sandbox-app";ambiguousPhone=false;squareBalance=420;
    vi.stubEnv("TENVO_SQUARE_DASHBOARD_URL",origin+"/admin/");
    for(const env of ["SANDBOX","PRODUCTION"]){
      vi.stubEnv(`TENVO_SQUARE_${env}_APPLICATION_ID`,`synthetic-${env.toLowerCase()}-app`);
      vi.stubEnv(`TENVO_SQUARE_${env}_APPLICATION_SECRET`,"synthetic-secret");
      vi.stubEnv(`TENVO_SQUARE_${env}_TOKEN_ENCRYPTION_KEY`,"b".repeat(64));
      vi.stubEnv(`TENVO_SQUARE_${env}_REDIRECT_URI`,origin+`/api/admin/integrations/square/${env.toLowerCase()}/callback`);
      vi.stubEnv(`TENVO_SQUARE_${env}_WEBHOOK_SIGNATURE_KEY`,`synthetic-${env.toLowerCase()}-webhook-key`);
      vi.stubEnv(`TENVO_SQUARE_${env}_WEBHOOK_NOTIFICATION_URL`,origin+`/api/webhooks/square/${env.toLowerCase()}`);
    }
    rateLimitPath="";rateLimitRetryAfter="12";unavailablePath="";rateLimitOnce=false;searchDelayMs=0;await resetSquareRateLimitsForTests();resetSellerVerificationsForTests();await clearMemberSnapshotCacheForTests();
    mockFetch.mockClear();vi.stubGlobal("fetch",mockFetch);
  });
  afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
  afterAll(async()=>{await pool.end();});
  it("requires staff session and rejects manager/staff connect, refresh, selection, disconnect and callbacks",async()=>{
    await request(app).get(route).expect(401);
    for(const agent of [worker,manager]){
      await agent.get(route).expect(403);
      for(const suffix of ["/connect","/refresh","/disconnect","/loyalty/lookup","/loyalty/member-search"])await agent.post(route+suffix).set("Origin",origin).send({phone:"5555550123"}).expect(403);
      await agent.put(route+"/selection").set("Origin",origin).send({}).expect(403);
      await agent.get(route+"/callback").query({state:"bad"}).expect(403);
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("requires selected tenant context for platform admins",async()=>{
    await platform.get(route).expect(403);
    await platform.post("/api/staff/switch-tenant").send({tenantId:f.tenant}).expect(204);
    const state=await start(platform);
    await platform.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect((await squareState(f.tenant,"sandbox")).status).toBe("connected");
    await platform.post("/api/staff/switch-tenant").send({tenantId:otherTenant}).expect(204);
    expect((await platform.get(route).expect(200)).body.merchant).toBeNull();
  });
  it("rejects missing/foreign Origin on mutations",async()=>{
    await owner.post(route+"/connect").send({}).expect(403);
    await owner.post(route+"/connect").set("Origin","https://attacker.example").send({}).expect(403);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("searches members by exact phone/email and partial name without crossing tenants",async()=>{
    const first=f.members[0].id;
    await pool.query("UPDATE members SET name='Kevin Pilot',email='kevin.pilot@example.test',phone=$1,phone_verified_at=now() WHERE id=$2",["+15555550123",first]);
    await pool.query("INSERT INTO members(tenant_id,name,email,phone) VALUES($1,'Kevin Pilot','kevin.second@example.test','+15555550124')",[f.tenant]);
    await pool.query("INSERT INTO members(tenant_id,name,email,phone) VALUES($1,'Kevin Pilot','other.kevin@example.test','+15555550125')",[otherTenant]);

    const byName=await owner.post(route+"/loyalty/member-search").set("Origin",origin).send({query:"kevin pilot"}).expect(200);
    expect(byName.body.results).toHaveLength(2);
    expect(byName.body.results.map((row:any)=>row.name)).toEqual(["Kevin Pilot","Kevin Pilot"]);
    expect(byName.body.truncated).toBe(false);
    const byEmail=await owner.post(route+"/loyalty/member-search").set("Origin",origin).send({query:"KEVIN.PILOT@example.test"}).expect(200);
    expect(byEmail.body.results).toHaveLength(1);
    expect(byEmail.body.results[0]).toMatchObject({
      id:first,name:"Kevin Pilot",phone:"+15555550123",phoneVerified:true,
      membership:{tier:"Synthetic eligibility fixture",status:"active"},
    });
    const byPhone=await owner.post(route+"/loyalty/member-search").set("Origin",origin).send({query:"(555) 555-0123"}).expect(200);
    expect(byPhone.body.results.map((row:any)=>row.id)).toEqual([first]);

    const otherTenantResults=await otherOwner.post(route+"/loyalty/member-search").set("Origin",origin).send({query:"kevin pilot"}).expect(200);
    expect(otherTenantResults.body.results).toHaveLength(1);
    expect(otherTenantResults.body.results[0].email).toBe("other.kevin@example.test");
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("rejects incomplete member searches and invalid phone numbers",async()=>{
    await owner.post(route+"/loyalty/member-search").set("Origin",origin).send({query:" "})
      .expect(400).expect(({body})=>expect(body.error).toBe("INVALID_MEMBER_SEARCH"));
    await owner.post(route+"/loyalty/member-search").set("Origin",origin).send({query:"555-12"})
      .expect(400).expect(({body})=>expect(body.error).toBe("INVALID_MEMBER_SEARCH"));
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("reports missing application setup without fake connection or provider calls",async()=>{
    vi.stubEnv("TENVO_SQUARE_SANDBOX_APPLICATION_SECRET","");
    const status=await owner.get(route).expect(200);
    expect(status.body).toMatchObject({status:"setup_needed",configured:false,merchant:null,rewardsActive:false});
    expect(status.body.setupNeeded).toContain("TENVO_SQUARE_SANDBOX_APPLICATION_SECRET");
    await owner.post(route+"/connect").set("Origin",origin).send({}).expect(503);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("builds real least-privilege sandbox authorization URL and stores only hashed state/session",async()=>{
    const state=await start(),row=(await pool.query("SELECT * FROM square_oauth_states")).rows[0];
    expect(row.state_hash).not.toBe(state);expect(row.state_hash).toHaveLength(64);expect(row.session_hash).toHaveLength(64);
    expect(new Date(row.expires_at).getTime()-Date.now()).toBeLessThanOrEqual(600000);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("completes server-side code exchange and never returns credentials",async()=>{
    const state=await connect();
    expect(state).toMatchObject({status:"connected",merchant:{id:merchant},rewardsActive:false,loyalty:{status:"select_locations"}});
    const db=(await pool.query("SELECT * FROM tenant_square_connections")).rows[0];
    expect(db.access_ciphertext).toMatch(/^v1\./);expect(db.refresh_ciphertext).toMatch(/^v1\./);
    const result=await owner.get(route).expect(200);
    expect(JSON.stringify(result.body)).not.toMatch(/synthetic-access|synthetic-refresh|ciphertext|synthetic-secret/);
  });
  it("returns a denial message without exchanging code or connecting",async()=>{
    const state=await start();
    const result=await owner.get(route+"/callback").query({state,error:"access_denied",error_description:"DO_NOT_EXPOSE"}).expect(303);
    expect(result.headers.location).toContain("square=denied");expect(result.headers.location).not.toContain("DO_NOT_EXPOSE");
    expect((await squareState(f.tenant,"sandbox")).status).toBe("disconnected");expect(mockFetch).not.toHaveBeenCalled();
    await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(400);
  });
  it("rejects wrong session, owner and tenant callback; headers cannot select another tenant",async()=>{
    const state=await start();
    await otherOwner.get(route+"/callback").query({state,code:"synthetic"}).expect(400);
    const second=request.agent(app);await second.post("/api/staff/login").send({email:"cbt-owner@example.test",password:"Synthetic-Cold-Beer-Only-2026"}).expect(200);
    await second.get(route+"/callback").query({state,code:"synthetic"}).expect(400);
    await owner.get(route).set("X-Tenant-Id",otherTenant).expect(200);
    expect(mockFetch).not.toHaveBeenCalled();
    await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect((await squareState(otherTenant,"sandbox")).merchant).toBeNull();
  });
  it("rejects expired state without provider calls",async()=>{
    const state=await start();await pool.query("UPDATE square_oauth_states SET expires_at=now()-interval '1 minute'");
    await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(400);expect(mockFetch).not.toHaveBeenCalled();
  });
  it("rejects replay after successful callback",async()=>{
    const state=await start();await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    mockFetch.mockClear();await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(400);expect(mockFetch).not.toHaveBeenCalled();
  });
  it("allows only one concurrent callback to exchange the authorization code",async()=>{
    const state=await start(),responses=await Promise.all([
      owner.get(route+"/callback").query({state,code:"synthetic"}),
      owner.get(route+"/callback").query({state,code:"synthetic"}),
    ]);
    expect(responses.map(r=>r.status).sort()).toEqual([303,400]);
    expect(mockFetch.mock.calls.filter(([url])=>new URL(String(url)).pathname==="/oauth2/token")).toHaveLength(1);
  });
  it("invalidates replaced authorization starts and old callbacks after disconnect",async()=>{
    const old=await start(),current=await start();
    await owner.get(route+"/callback").query({state:old,code:"synthetic"}).expect(400);
    let status=await squareState(f.tenant,"sandbox");
    await disconnectSquare(f.tenant,"sandbox",status.generation);
    await owner.get(route+"/callback").query({state:current,code:"synthetic"}).expect(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("rejects already-consumed in-flight callback if disconnected before completion",async()=>{
    const url=await beginSquare(f.tenant,f.owner.id,"session-a","sandbox"),state=new URL(url).searchParams.get("state")!;
    const generation=await consumeSquareState(f.tenant,f.owner.id,"session-a","sandbox",state);
    await disconnectSquare(f.tenant,"sandbox",generation);
    await expect(completeSquare(f.tenant,f.owner.id,"sandbox",generation,"synthetic")).rejects.toMatchObject({reason:"invalid_state"});
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("separates test/live state and credentials",async()=>{
    const state=await start();
    await owner.get("/api/admin/integrations/square/production/callback").query({state,code:"synthetic"}).expect(400);
    await connect();expect((await squareState(f.tenant,"production")).merchant).toBeNull();
    await owner.get("/api/admin/integrations/square/bogus").expect(404);
    expect(mockFetch.mock.calls.every(([url])=>new URL(String(url)).host==="connect.squareupsandbox.com")).toBe(true);
  });
  it("validates merchant identity against token introspection",async()=>{
    appId="wrong-application";const state=await start();
    const result=await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect(result.headers.location).toContain("square=failed");expect((await squareState(f.tenant,"sandbox")).merchant).toBeNull();
  });
  it("rejects credentials granting payment creation or other unrequested privileges",async()=>{
    scopes.push("PAYMENTS_WRITE");const state=await start();
    const result=await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect(result.headers.location).toContain("square=failed");expect((await squareState(f.tenant,"sandbox")).merchant).toBeNull();
  });
  it("reports reduced permissions truthfully, never rewards active",async()=>{
    scopes=scopes.filter(s=>s!=="LOYALTY_WRITE");await connect();
    const status=await squareState(f.tenant,"sandbox");
    expect(status.missingPermissions).toContain("LOYALTY_WRITE");expect(status.loyalty.status).toBe("permission_missing");expect(status.rewardsActive).toBe(false);
  });
  it("only saves active locations owned by the verified merchant and rejects stale generations",async()=>{
    const state=await connect();
    for(const [merchantId,locationIds]of [["foreign",["active-a"]],[merchant,["foreign-location"]],[merchant,["inactive"]]] as const)
      await owner.put(route+"/selection").set("Origin",origin).send({merchantId,locationIds,generation:state.generation}).expect(400);
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:state.generation-1}).expect(409);
    const saved=await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:state.generation}).expect(200);
    expect(saved.body.selectedLocationIds).toEqual(["active-a"]);expect(saved.body.loyalty.status).toBe("available");
    const outside=await selectSquareLocations(f.tenant,"sandbox",merchant,["active-b"],state.generation);expect(outside.loyalty.status).toBe("location_not_in_program");
  });
  it("prevents one active merchant from being attached to two restaurants",async()=>{
    await connect();const state=await start(otherOwner);
    const result=await otherOwner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect(result.headers.location).toContain("square=failed");expect((await squareState(otherTenant,"sandbox")).merchant).toBeNull();
  });
  it("automatically renews due credentials once under concurrent status refresh",async()=>{
    await connect();await pool.query("UPDATE tenant_square_connections SET expires_at=now()-interval '1 hour'");
    const states=await Promise.all([refreshSquare(f.tenant,"sandbox"),refreshSquare(f.tenant,"sandbox")]);
    expect(renewCalls).toBe(1);expect(states.every(s=>s.status==="connected")).toBe(true);
  });
  it("background renewal handles due connections without changing entitlements",async()=>{
    await connect();const before=(await pool.query("SELECT count(*) AS n FROM memberships")).rows[0].n;
    await pool.query("UPDATE tenant_square_connections SET token_issued_at=now()-interval '8 days'");
    await renewSquareConnections();expect(renewCalls).toBe(1);
    expect((await pool.query("SELECT count(*) AS n FROM memberships")).rows[0].n).toBe(before);
    expect((await pool.query("SELECT operating_mode FROM tenants WHERE id=$1",[f.tenant])).rows[0].operating_mode).toBe("club");
  });
  it("automatically detects revoked authorization during scheduled status checks",async()=>{
    await connect();
    await pool.query("UPDATE tenant_square_connections SET last_checked_at=now()-interval '2 hours'");
    failPath="/oauth2/token/status";failStatus=401;
    await renewSquareConnections();
    expect((await squareState(f.tenant,"sandbox")).status).toBe("needs_reconnect");
    expect(renewCalls).toBe(0);
  });
  it("handles expired refresh credentials without claiming a connected account",async()=>{
    await connect();await pool.query("UPDATE tenant_square_connections SET expires_at=now()-interval '1 hour'");
    failPath="/oauth2/token";failStatus=401;
    const status=await refreshSquare(f.tenant,"sandbox");
    expect(status).toMatchObject({status:"needs_reconnect",error:"authorization",rewardsActive:false});
  });
  it("handles provider revocation by invalidating credentials and requiring reconnect",async()=>{
    await connect();failPath="/oauth2/token/status";failStatus=401;
    const state=await refreshSquare(f.tenant,"sandbox");expect(state.status).toBe("needs_reconnect");
    const row=(await pool.query("SELECT access_ciphertext,refresh_ciphertext FROM tenant_square_connections")).rows[0];
    expect(row).toEqual({access_ciphertext:null,refresh_ciphertext:null});
  });
  it("does not lose rotated refresh credentials when a later status read fails",async()=>{
    await connect();await pool.query("UPDATE tenant_square_connections SET expires_at=now()-interval '1 hour'");
    failPath="/v2/locations";const state=await refreshSquare(f.tenant,"sandbox");expect(state.status).toBe("error");expect(renewCalls).toBe(1);
    failPath="";expect((await refreshSquare(f.tenant,"sandbox")).status).toBe("connected");expect(renewCalls).toBe(1);
  });
  it("does not expose raw provider failures in callback messages",async()=>{
    failPath="/oauth2/token";const state=await start();
    const result=await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect(result.headers.location).toContain("square=failed");expect(result.text).not.toContain("DO_NOT_EXPOSE");
  });
  it("shows no-program Loyalty readiness without starting a subscription",async()=>{
    failPath="/v2/loyalty/programs/main";failStatus=404;await connect();
    const state=await squareState(f.tenant,"sandbox");
    const saved=await selectSquareLocations(f.tenant,"sandbox",merchant,["active-a"],state.generation);
    expect(saved.loyalty.status).toBe("no_program");expect(saved.rewardsActive).toBe(false);
    expect(mockFetch.mock.calls.filter(([url,init])=>String(url).includes("/v2/")&&init.method!=="GET")).toHaveLength(0);
  });
  it("looks up the exact Square account and returns deduplicated selected-location data only",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    mockFetch.mockClear();
    const result=await lookup().expect(200);
    expect(result.body).toMatchObject({
      source:"square",
      customer:{name:"Sample Customer",phoneLastFour:"0123"},
      account:{balance:420,lifetimePoints:800},
      program:{status:"available",selectedLocations:[{id:"active-a",name:"Synthetic North"}]},
      availableRewards:[{id:"reward-one",tierId:"tier-100",status:"ISSUED"}],
      purchases:{status:"available",orders:[{id:"order-one",locationId:"active-a",totalMoney:{amount:2500,currency:"USD"}}]},
    });
    expect(result.body.activity).toHaveLength(1);
    expect(result.body.activity[0]).toMatchObject({id:"event-earn",points:25,orderId:"order-one"});
    expect(result.body.program.accrualRules[0]).toMatchObject({accrualType:"SPEND",points:1});
    expect(result.body.program.rewardTiers[0]).toMatchObject({name:"$5 Off",points:100,definition:{discountType:"FIXED_PERCENTAGE"}});
    expect(result.body.program.promotions.map((promotion:any)=>promotion.status).sort()).toEqual(["ACTIVE","SCHEDULED"]);
    expect(result.body.notes.join(" ")).toContain("Tenvo does not earn");
    const retried=await lookup().expect(200);
    expect(retried.body.activity.map((event:any)=>event.id)).toEqual(result.body.activity.map((event:any)=>event.id));
    expect(retried.body.account.balance).toBe(result.body.account.balance);
    const readOnlyPostPaths=new Set([
      "/oauth2/token/status",
      "/v2/loyalty/accounts/search",
      "/v2/loyalty/events/search",
      "/v2/loyalty/rewards/search",
    ]);
    const writes=mockFetch.mock.calls.filter(([url,init])=>{
      const path=new URL(String(url)).pathname;
      return init.method!=="GET"&&!(init.method==="POST"&&readOnlyPostPaths.has(path));
    });
    expect(writes).toHaveLength(0);
    expect(JSON.stringify(result.body)).not.toMatch(/synthetic-access|synthetic-refresh|ciphertext|synthetic-secret/);
  });
  it("requires a tenant member and verified phone before reading Square",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    mockFetch.mockClear();
    await owner.post(route+"/loyalty/lookup").set("Origin",origin).send({memberId:"not-a-uuid"}).expect(400);
    await lookup(owner,randomUUID()).expect(404);
    await pool.query("UPDATE members SET phone_verified_at=NULL WHERE id=$1",[f.members[0].id]);
    await lookup().expect(409);
    expect(mockFetch).not.toHaveBeenCalled();
    await pool.query("UPDATE members SET phone=$1,phone_verified_at=now() WHERE id=$2",["+15555550199",f.members[0].id]);
    const notFound=await lookup().expect(404);
    expect(notFound.body).toMatchObject({reason:"not_found"});
    expect(JSON.stringify(notFound.body)).not.toContain("Sample Customer");
    expect(mockFetch.mock.calls.some(([url])=>new URL(String(url)).pathname==="/v2/loyalty/accounts/search")).toBe(true);
  });
  it("refuses ambiguous phone mappings without exposing a Square account",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    ambiguousPhone=true;
    const result=await lookup().expect(409);
    expect(result.body).toMatchObject({reason:"ambiguous_customer"});
    expect(result.body.message).not.toContain("account-one");
    expect(mockFetch.mock.calls.some(([url])=>new URL(String(url)).pathname==="/v2/loyalty/accounts/account-one")).toBe(false);
  });
  it("does not let another tenant read the connected restaurant's Square data",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    mockFetch.mockClear();
    await lookup(otherOwner).expect(404);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("returns a safe temporary error when Square read calls fail",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    failPath="/v2/loyalty/accounts/search";
    const result=await lookup().expect(502);
    expect(result.body.message).toContain("Square could not complete this read");
    expect(JSON.stringify(result.body)).not.toContain("DO_NOT_EXPOSE_PROVIDER_DETAIL");
  });
  it("keeps the current balance available when promotion or linked-order reads are partial",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    failPath="/v2/loyalty/programs/synthetic-program/promotions";
    let result=await lookup().expect(200);
    expect(result.body.account.balance).toBe(420);
    expect(result.body.program.promotionsStatus).toBe("temporarily_unavailable");
    failPath="/v2/orders/order-one";
    // Within 30 seconds and with no new notification, history and orders are reused, not re-read.
    mockFetch.mockClear();
    result=await lookup().expect(200);
    expect(result.body.freshness).toBe("cached");
    expect(mockFetch.mock.calls.some(([url])=>new URL(String(url)).pathname.startsWith("/v2/orders/"))).toBe(false);
    await clearMemberSnapshotCacheForTests();
    result=await lookup().expect(200);
    expect(result.body.account.balance).toBe(420);
    expect(result.body.purchases.status).toBe("partial");
    expect(result.body.purchases.orders).toEqual([]);
  });
  it("rejects forged Square notifications before persisting anything",async()=>{
    await connect();
    const body=loyaltyEvent("forged-event","2026-11-19T10:00:00Z");
    const forged=await signedNotification(body,"sandbox","not-a-square-signature").expect(401);
    expect(forged.body.error).toBe("SQUARE_WEBHOOK_SIGNATURE_INVALID");
    const wrongEnvironment=await signedNotification(body,"sandbox")
      .set("square-environment","Production").expect(401);
    expect(wrongEnvironment.body.error).toBe("SQUARE_WEBHOOK_ENVIRONMENT_MISMATCH");
    expect((await pool.query("SELECT count(*)::int AS n FROM square_webhook_events")).rows[0].n).toBe(0);
  });
  it("accepts signed earn and redemption events once, then reads Square's current balance",async()=>{
    const state=await connect();
    await selectSquareLocations(f.tenant,"sandbox",merchant,["active-a"],state.generation);
    squareBalance=445;
    const earn=loyaltyEvent("earn-once","2026-11-19T10:00:00Z","ACCUMULATE_POINTS");
    await signedNotification(earn).expect(200).expect(({body})=>expect(body).toMatchObject({received:true,duplicate:false}));
    await signedNotification(earn).expect(200).expect(({body})=>expect(body).toMatchObject({received:true,duplicate:true}));
    expect((await pool.query("SELECT count(*)::int AS n FROM square_webhook_events")).rows[0].n).toBe(1);
    const earned=await lookup().expect(200);
    expect(earned.body.account.balance).toBe(445);
    expect(earned.body.channelToken).toBeTruthy();
    expect(earned.body.loyaltyAccountId).toBeUndefined();

    squareBalance=345;
    await signedNotification(loyaltyEvent("redeem-once","2026-11-19T10:01:00Z","REDEEM_REWARD")).expect(200);
    const redeemed=await lookup().expect(200);
    expect(redeemed.body.account.balance).toBe(345);
    expect((await pool.query("SELECT count(*)::int AS n FROM square_webhook_events")).rows[0].n).toBe(2);
    const stored=await pool.query("SELECT event_id,event_type,loyalty_account_id,scope FROM square_webhook_events ORDER BY id");
    expect(stored.rows).toEqual([
      {event_id:"earn-once",event_type:"loyalty.event.created",loyalty_account_id:"account-one",scope:"account"},
      {event_id:"redeem-once",event_type:"loyalty.event.created",loyalty_account_id:"account-one",scope:"account"},
    ]);
    expect(JSON.stringify(stored.rows)).not.toMatch(/points|balance|phone/i);
  });
  it("uses receive order and per-account filtering instead of applying delayed event deltas",async()=>{
    await connect();
    await signedNotification(loyaltyEvent("newer-first","2026-11-19T10:05:00Z","ACCUMULATE_POINTS","account-one")).expect(200);
    await signedNotification(loyaltyEvent("older-delayed","2026-11-19T09:55:00Z","ADJUST_POINTS","account-two")).expect(200);
    await signedNotification({
      merchant_id:merchant,event_id:"program-update",type:"loyalty.program.updated",
      created_at:"2026-11-19T09:00:00Z",data:{id:"synthetic-program"},
    }).expect(200);
    const accountFeed=await readSquareLoyaltyUpdates(f.tenant,"sandbox","account-one","0");
    expect(accountFeed.rows.map((row:any)=>row.event_type)).toEqual(["loyalty.event.created","loyalty.program.updated"]);
    expect(accountFeed.rows.map((row:any)=>row.id)).toEqual([...accountFeed.rows.map((row:any)=>row.id)].sort((a:string,b:string)=>BigInt(a)<BigInt(b)?-1:1));
    expect(accountFeed.rows.every((row:any)=>!("balance" in row)&&!("points" in row))).toBe(true);
    const otherTenantFeed=await readSquareLoyaltyUpdates(otherTenant,"sandbox","account-one","0");
    expect(otherTenantFeed.rows).toEqual([]);
    const status=await squareState(f.tenant,"sandbox");
    expect(status.webhook).toMatchObject({configured:true,status:"receiving",lastEventType:"loyalty.program.updated"});
    class SyntheticResponse extends EventEmitter {
      chunks:string[]=[];
      writableEnded=false;
      status(){return this;}
      set(){return this;}
      flushHeaders(){}
      write(chunk:string){this.chunks.push(chunk);if(chunk.includes("event: square.loyalty.changed"))queueMicrotask(()=>this.emit("close"));return true;}
      end(){this.writableEnded=true;this.emit("close");}
    }
    const capture=async(after:string)=>{
      const {streamSquareLoyaltyUpdates}=await import("../src/server/square/webhooks");
      const response=new SyntheticResponse();
      streamSquareLoyaltyUpdates({log:{warn:vi.fn()}} as any,response as any,{
        tenantId:f.tenant,environment:"sandbox",loyaltyAccountId:"account-one",after,
      });
      await vi.waitFor(()=>expect(response.chunks.join("")).toContain("event: square.loyalty.changed"));
      return response.chunks.join("");
    };
    const replay=await capture("0");
    const allStored=await pool.query("SELECT id::text AS id,event_id FROM square_webhook_events WHERE tenant_id=$1 AND environment='sandbox'",[f.tenant]);
    const unrelatedId=allStored.rows.find((row:any)=>row.event_id==="older-delayed")?.id;
    expect(replay).toContain(`id: ${accountFeed.rows[0].id}`);
    expect(replay).toContain(`id: ${accountFeed.rows[1].id}`);
    expect(replay).not.toContain(`id: ${unrelatedId}`);
    expect(replay).not.toMatch(/account-two|points|balance/);
    const resumed=await capture(accountFeed.rows[0].id);
    expect(resumed).toContain(`id: ${accountFeed.rows[1].id}`);
    expect(resumed).not.toContain(`id: ${accountFeed.rows[0].id}`);
  });
  it("keeps identical sandbox and production event IDs separate",async()=>{
    await connect();
    await connectProduction();
    const body=loyaltyEvent("same-square-event-id","2026-11-19T10:00:00Z");
    await signedNotification(body,"sandbox").expect(200);
    await signedNotification(body,"production").expect(200);
    const rows=await pool.query("SELECT environment,event_id FROM square_webhook_events ORDER BY environment");
    expect(rows.rows).toEqual([
      {environment:"production",event_id:"same-square-event-id"},
      {environment:"sandbox",event_id:"same-square-event-id"},
    ]);
    expect((await squareState(f.tenant,"sandbox")).webhook.status).toBe("receiving");
    expect((await squareState(f.tenant,"production")).webhook.status).toBe("receiving");
  });
  it("recovers a retried notification after a storage interruption",async()=>{
    await connect();
    const body=loyaltyEvent("retry-after-outage","2026-11-19T10:00:00Z");
    // Fail the first lookup directly: pool.query uses callback-style connect internally.
    const failedConnect=vi.spyOn(pool,"query").mockRejectedValueOnce(new Error("synthetic database outage"));
    await signedNotification(body).expect(503);
    failedConnect.mockRestore();
    await signedNotification(body).expect(200).expect(({body:result})=>expect(result).toMatchObject({received:true,duplicate:false}));
    expect((await pool.query("SELECT count(*)::int AS n FROM square_webhook_events WHERE event_id='retry-after-outage'")).rows[0].n).toBe(1);
  });
  it("keeps direct Square snapshots available before the event-feed migration is staged",async()=>{
    const state=await connect();
    await selectSquareLocations(f.tenant,"sandbox",merchant,["active-a"],state.generation);
    const missingTable=Object.assign(new Error("synthetic missing event table"),{code:"42P01"});
    const query=vi.spyOn(pool,"query").mockRejectedValueOnce(missingTable);
    expect(await latestSquareWebhookCursor(f.tenant,"sandbox")).toBe("0");
    query.mockRestore();
    const result=await lookup().expect(200);
    expect(result.body.account.balance).toBe(420);
    expect(result.body.eventCursor).toBe("0");
  });
  it("serves only a verified member's production account and binds the stream to that member",async()=>{
    const state=await connectProduction();
    await selectSquareLocations(f.tenant,"production",merchant,["active-a"],state.generation);
    const firstMemberId=f.members[0].id,secondMemberId=f.members[1].id;
    await pool.query("UPDATE members SET phone=$1,phone_verified_at=now() WHERE id=$2",["+15555550123",firstMemberId]);
    await pool.query("UPDATE members SET phone=$1,phone_verified_at=now() WHERE id=$2",["+15555550199",secondMemberId]);
    const firstToken=randomBytes(32).toString("base64url"),secondToken=randomBytes(32).toString("base64url");
    for(const [memberId,token]of [[firstMemberId,firstToken],[secondMemberId,secondToken]] as const)
      await pool.query("INSERT INTO member_sessions(tenant_id,member_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",
        [f.tenant,memberId,tokenHash(token)]);

    await request(app).get("/api/me/square-loyalty").expect(401);
    await pool.query("INSERT INTO square_loyalty_pilots(tenant_id,enabled) VALUES($1,true)",[f.tenant]);
    await pool.query("INSERT INTO square_loyalty_pilot_members(tenant_id,member_id) VALUES($1,$2),($1,$3)",[f.tenant,firstMemberId,secondMemberId]);
    const result=await request(app).get("/api/me/square-loyalty").set("Authorization",`Bearer ${firstToken}`).expect(200);
    expect(result.body).toMatchObject({
      environment:"production",
      account:{balance:420},
      program:{status:"available"},
    });
    expect(result.body).not.toHaveProperty("customer");
    expect(result.body).not.toHaveProperty("purchases");
    expect(result.body).not.toHaveProperty("loyaltyAccountId");
    expect(verifySquareLoyaltyChannelToken(result.body.channelToken,f.tenant,"production",{type:"member",id:firstMemberId})).toBe("account-one");
    expect(verifySquareLoyaltyChannelToken(result.body.channelToken,f.tenant,"production",{type:"member",id:secondMemberId})).toBeNull();
    const missing=await request(app).get("/api/me/square-loyalty").set("Authorization",`Bearer ${secondToken}`).expect(404);
    expect(missing.body).toMatchObject({error:"SQUARE_ACCOUNT_NOT_FOUND",accountMatch:"not_found"});
    await request(app).get("/api/me/square-loyalty/events")
      .set("Authorization",`Bearer ${secondToken}`).query({channel:result.body.channelToken}).expect(401);
  });
  describe("live Square Loyalty pilot",()=>{
    const pilotRoute="/api/admin/integrations/square/production/pilot";
    async function memberToken(memberId:string,tenantId=f.tenant){
      const token=randomBytes(32).toString("base64url");
      await pool.query("INSERT INTO member_sessions(tenant_id,member_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[tenantId,memberId,tokenHash(token)]);
      return token;
    }
    async function readyProduction(){
      const state=await connectProduction();
      await selectSquareLocations(f.tenant,"production",merchant,["active-a"],state.generation);
    }
    const me=(token:string,path="")=>request(app).get("/api/me/square-loyalty"+path).set("Authorization",`Bearer ${token}`);
    const squareCalls=()=>mockFetch.mock.calls.filter(([input])=>new URL(String(input)).pathname.startsWith("/v2/loyalty/accounts")).length;

    it("is disabled with an empty tester list by default and never calls Square for ineligible members",async()=>{
      await readyProduction();
      const token=await memberToken(f.members[0].id);
      mockFetch.mockClear();
      const state=await owner.get(pilotRoute).expect(200);
      expect(state.body).toMatchObject({enabled:false,testers:[],readiness:{ready:true,squareConnected:true,loyaltyReadGranted:true,locationSelected:true}});
      const eligibility=await me(token,"/eligibility").expect(200);
      expect(eligibility.body).toEqual({eligible:false,status:"not_enabled",environment:"production",restaurantName:expect.any(String),phoneLastFour:null,
        message:expect.any(String),guidance:null});
      const read=await me(token).expect(403);
      expect(read.body).toMatchObject({error:"SQUARE_LOYALTY_NOT_ENABLED",eligibility:{status:"not_enabled"}});
      expect(read.body).not.toHaveProperty("account");
      // Enabled pilot but member not listed: still not enabled, still no Square call.
      await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
      await me(token).expect(403);
      expect(squareCalls()).toBe(0);
    });

    it("lets only owners and selected-tenant platform admins manage the pilot, with origin checks",async()=>{
      await readyProduction();
      await request(app).get(pilotRoute).expect(401);
      for(const agent of [worker,manager]){
        await agent.get(pilotRoute).expect(403);
        await agent.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(403);
        await agent.post(pilotRoute+"/testers").set("Origin",origin).send({memberId:f.members[0].id}).expect(403);
      }
      await owner.put(pilotRoute).send({enabled:true}).expect(403);
      await owner.put(pilotRoute).set("Origin","https://evil.example").send({enabled:true}).expect(403);
      await owner.get("/api/admin/integrations/square/sandbox/pilot").expect(404);
      await owner.put(pilotRoute).set("Origin",origin).send({enabled:"yes"}).expect(400);
      expect((await pool.query("SELECT count(*)::int n FROM square_loyalty_pilots")).rows[0].n).toBe(0);
      await platform.post("/api/staff/switch-tenant").send({tenantId:f.tenant}).expect(204);
      await platform.post(pilotRoute+"/testers").set("Origin",origin).send({memberId:f.members[0].id}).expect(201);
      await platform.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
      expect((await owner.get(pilotRoute).expect(200)).body).toMatchObject({enabled:true,testers:[expect.objectContaining({memberId:f.members[0].id})]});
      await platform.post("/api/staff/switch-tenant").send({tenantId:otherTenant}).expect(204);
      expect((await platform.get(pilotRoute).expect(200)).body).toMatchObject({enabled:false,testers:[]});
    });

    it("rejects testers from another restaurant and keeps each restaurant's list separate",async()=>{
      await readyProduction();
      const foreign=(await pool.query("INSERT INTO members(tenant_id,name,email,phone,phone_verified_at,status) VALUES($1,'Other diner','other-diner@example.test','+15555550123',now(),'active') RETURNING id",[otherTenant])).rows[0].id;
      await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId:foreign}).expect(404);
      await otherOwner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId:f.members[0].id}).expect(404);
      await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId:f.members[0].id}).expect(201);
      await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
      const other=await otherOwner.get(pilotRoute).expect(200);
      expect(other.body).toMatchObject({enabled:false,testers:[]});
      // The foreign member shares the phone number but belongs to another restaurant without Square.
      const foreignToken=await memberToken(foreign,otherTenant);
      await me(foreignToken).expect(403);
      await pool.query("DELETE FROM members WHERE id=$1",[foreign]);
    });

    it("serves a listed member's own Square snapshot with register guidance and no write actions",async()=>{
      await readyProduction();
      const memberId=f.members[0].id;
      await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId}).expect(201);
      const listed=await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
      expect(listed.body.testers).toEqual([expect.objectContaining({memberId,phoneLastFour:"0123",phoneVerified:true,eligibility:"eligible"})]);
      const token=await memberToken(memberId);
      const eligibility=await me(token,"/eligibility").expect(200);
      expect(eligibility.body).toMatchObject({eligible:true,status:"eligible",phoneLastFour:"0123",message:null,
        guidance:{earn:expect.stringContaining("0123"),redeem:expect.stringContaining("cashier")}});
      const snapshot=await me(token).expect(200);
      expect(snapshot.body).toMatchObject({source:"square",environment:"production",account:{balance:420,lifetimePoints:800},
        program:{rewardTiers:[expect.objectContaining({id:"tier-100",points:100})]},guidance:eligibility.body.guidance});
      expect(snapshot.body.activity.map((a:any)=>a.id)).toEqual(["event-earn"]);
      for(const key of ["customer","purchases","notes","loyaltyAccountId"])expect(snapshot.body).not.toHaveProperty(key);
      const writes=mockFetch.mock.calls.filter(([input])=>/\/v2\/loyalty\/(accounts\/[^/]+\/accumulate|accounts\/[^/]+\/adjust|rewards$|rewards\/[^/]+\/redeem)/.test(new URL(String(input)).pathname));
      expect(writes).toHaveLength(0);
      await request(app).post("/api/me/square-loyalty").set("Authorization",`Bearer ${token}`).send({}).expect(404);
    });

    it("handles a missing Square account (Square returns {}) and ambiguous matches without exposing an account",async()=>{
      await readyProduction();
      const memberId=f.members[1].id;
      await pool.query("UPDATE members SET phone=$1,phone_verified_at=now() WHERE id=$2",["+15555550199",memberId]);
      await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId}).expect(201);
      await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId:f.members[0].id}).expect(201);
      await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
      const original=mockFetch.getMockImplementation()!;
      mockFetch.mockImplementation(async(input:any,init:any)=>new URL(String(input)).pathname==="/v2/loyalty/accounts/search"
        &&JSON.parse(init.body).query.mappings[0].phone_number==="+15555550199"?new Response("{}"):original(input,init));
      const missing=await me(await memberToken(memberId)).expect(404);
      expect(missing.body).toMatchObject({error:"SQUARE_ACCOUNT_NOT_FOUND",accountMatch:"not_found",message:expect.stringContaining("0199")});
      expect(missing.body).not.toHaveProperty("account");
      // A repeat read (the app refreshing) reuses the answer instead of searching Square again.
      const searches=()=>mockFetch.mock.calls.filter(([input]:any[])=>new URL(String(input)).pathname==="/v2/loyalty/accounts/search").length;
      const searchedBefore=searches();
      await me(await memberToken(memberId)).expect(404);
      expect(searches()).toBe(searchedBefore);
      mockFetch.mockImplementation(original);
      ambiguousPhone=true;
      const ambiguous=await me(await memberToken(f.members[0].id)).expect(409);
      expect(ambiguous.body).toMatchObject({error:"SQUARE_ACCOUNT_AMBIGUOUS",accountMatch:"ambiguous"});
      expect(JSON.stringify(ambiguous.body)).not.toContain("account-one");
    });

    it("requires a verified phone and an active member even when listed",async()=>{
      await readyProduction();
      const memberId=f.members[0].id;
      await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId}).expect(201);
      await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
      const token=await memberToken(memberId);
      await pool.query("UPDATE members SET phone_verified_at=NULL WHERE id=$1",[memberId]);
      expect((await me(token).expect(409)).body).toMatchObject({error:"VERIFIED_PHONE_REQUIRED",eligibility:{status:"phone_verification_required"}});
      await pool.query("UPDATE members SET phone_verified_at=now(),status='paused' WHERE id=$1",[memberId]);
      expect((await me(token,"/eligibility").expect(200)).body.status).toBe("member_inactive");
      await pool.query("UPDATE members SET status='active' WHERE id=$1",[memberId]);
    });

    it("streams only the member's webhook invalidations and closes after removal from the pilot",async()=>{
      await readyProduction();
      const memberId=f.members[0].id;
      await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId}).expect(201);
      await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
      const token=await memberToken(memberId);
      const snapshot=await me(token).expect(200);
      await signedNotification(loyaltyEvent("pilot-own",new Date().toISOString()),"production").expect(200);
      await signedNotification(loyaltyEvent("pilot-other",new Date().toISOString(),"ACCUMULATE_POINTS","account-two"),"production").expect(200);
      const stream=await me(token,`/events?channel=${encodeURIComponent(snapshot.body.channelToken)}&after=${snapshot.body.eventCursor}`)
        .buffer(true).parse((res,cb)=>{let text="";res.on("data",(c:Buffer)=>{text+=c.toString();if(text.includes("square.loyalty.changed"))(res as any).destroy();});res.on("close",()=>cb(null,text));res.on("end",()=>cb(null,text));})
        .catch((e:any)=>e.response??{body:String(e)});
      const body=String((stream as any).body??"");
      expect(body).toContain("event: square.loyalty.changed");
      expect(body.match(/^id: /gm)?.length).toBe(1);
      await owner.delete(pilotRoute+"/testers/"+memberId).set("Origin",origin).expect(200);
      const blocked=await me(token,`/events?channel=${encodeURIComponent(snapshot.body.channelToken)}`).expect(403);
      expect(blocked.body.error).toBe("SQUARE_LOYALTY_NOT_ENABLED");
      await me(token).expect(403);
    });

    async function eligibleMember(){
      await readyProduction();
      const memberId=f.members[0].id;
      await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId}).expect(201);
      await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
      return memberToken(memberId);
    }
    const squareReads=()=>mockFetch.mock.calls.length;

    it("keeps a confirmed balance and rewards when Square rate-limits history, honoring Retry-After",async()=>{
      const token=await eligibleMember();
      rateLimitPath="/v2/loyalty/events/search";rateLimitRetryAfter="12";
      mockFetch.mockClear();
      const partial=await me(token).expect(200);
      expect(partial.headers["retry-after"]).toBe("12");
      expect(partial.body).toMatchObject({
        account:{balance:420,lifetimePoints:800},
        availableRewards:[expect.objectContaining({id:"reward-one",status:"ISSUED"})],rewardsStatus:"available",
        activity:[],activityHasMore:false,activityStatus:"temporarily_unavailable",
        dataStatus:"partial",retryAfterSeconds:12,freshness:"live",
      });
      expect(JSON.stringify(partial.body)).not.toContain("DO_NOT_EXPOSE");
      const eventCalls=mockFetch.mock.calls.filter(([input])=>new URL(String(input)).pathname==="/v2/loyalty/events/search").length;
      expect(eventCalls).toBe(1);
      // Within the retry window the same member gets the same confirmed snapshot without new Square reads.
      rateLimitPath="";const before=squareReads();
      const again=await me(token).expect(200);
      expect(squareReads()).toBe(before);
      expect(again.body).toMatchObject({freshness:"cached",activityStatus:"temporarily_unavailable",account:{balance:420}});
      // The owner lookup shares the member's confirmed balance and the seller's back-off:
      // it shows the balance, marks its own history pending, and does not call Square.
      const ownerRead=await owner.post("/api/admin/integrations/square/production/loyalty/lookup").set("Origin",origin).send({memberId:f.members[0].id}).expect(200);
      expect(ownerRead.body).toMatchObject({freshness:"cached",syncedAt:partial.body.syncedAt,account:{balance:420},
        activityStatus:"temporarily_unavailable",dataStatus:"partial",retryAfterSeconds:expect.any(Number)});
      expect(Number(ownerRead.headers["retry-after"])).toBeGreaterThan(0);
      expect(squareReads()).toBe(before);
      expect((await squareState(f.tenant,"production")).status).toBe("connected");
    });

    it("marks rewards unavailable instead of reporting none, with a default back-off when Square sends no Retry-After",async()=>{
      const token=await eligibleMember();
      rateLimitPath="/v2/loyalty/rewards/search";rateLimitRetryAfter=null;
      const partial=await me(token).expect(200);
      // History is not read during the back-off either; both sections say so instead of reporting none.
      expect(partial.body).toMatchObject({account:{balance:420},availableRewards:[],rewardHistory:[],rewardsStatus:"temporarily_unavailable",
        activityStatus:"temporarily_unavailable",activity:[],dataStatus:"partial",retryAfterSeconds:30});
    });

    it("reuses a fresh snapshot until a signed Square notification arrives",async()=>{
      const token=await eligibleMember();
      const first=await me(token).expect(200);
      expect(first.body).toMatchObject({freshness:"live",dataStatus:"complete",retryAfterSeconds:null,activityStatus:"available",rewardsStatus:"available"});
      expect(first.headers["retry-after"]).toBeUndefined();
      const reads=squareReads();
      const cached=await me(token).expect(200);
      expect(squareReads()).toBe(reads);
      expect(cached.body).toMatchObject({freshness:"cached",eventCursor:first.body.eventCursor,syncedAt:first.body.syncedAt});
      expect(cached.body.channelToken).toEqual(expect.any(String));
      await signedNotification(loyaltyEvent("cache-bust",new Date().toISOString()),"production").expect(200);
      squareBalance=445;
      const live=await me(token).expect(200);
      expect(squareReads()).toBeGreaterThan(reads);
      expect(live.body).toMatchObject({freshness:"live",account:{balance:445}});
      expect(BigInt(live.body.eventCursor)).toBeGreaterThan(BigInt(first.body.eventCursor));
      // A different member never receives this member's cached snapshot.
      await pool.query("UPDATE members SET phone=$1,phone_verified_at=now() WHERE id=$2",["+15555550177",f.members[1].id]);
      await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId:f.members[1].id}).expect(201);
      const other=await me(await memberToken(f.members[1].id)).expect(404);
      expect(other.body.error).toBe("SQUARE_ACCOUNT_NOT_FOUND");
      // Removal is enforced before any cached snapshot is returned.
      await owner.delete(pilotRoute+"/testers/"+f.members[0].id).set("Origin",origin).expect(200);
      await me(token).expect(403);
    });

    describe("shared balance reads under Square rate limits",{timeout:20000},()=>{
      const callsTo=(path:string,method?:string)=>mockFetch.mock.calls.filter(([input,init])=>
        new URL(String(input)).pathname===path&&(!method||(init?.method??"GET")===method)).length;
      const searches=()=>callsTo("/v2/loyalty/accounts/search");
      const ownerLookup=()=>owner.post("/api/admin/integrations/square/production/loyalty/lookup").set("Origin",origin).send({memberId:f.members[0].id});
      const storedRows=async()=>(await pool.query("SELECT count(*)::int AS n FROM square_loyalty_snapshots")).rows[0].n;
      const programEvent=(eventId:string)=>({merchant_id:merchant,event_id:eventId,type:"loyalty.program.updated",
        created_at:new Date().toISOString(),data:{type:"loyalty_program",id:"synthetic-program"}});
      // Simulates a second API instance: no process-local state, only the shared database.
      const asOtherInstance=async()=>{clearSquareReadCachesForTests();resetSellerVerificationsForTests();await resetSquareRateLimitsForTests({localOnly:true});};

      it("reads the balance with one account search and no follow-up account read",async()=>{
        const token=await eligibleMember();
        mockFetch.mockClear();
        const first=await me(token).expect(200);
        expect(first.body).toMatchObject({freshness:"live",account:{balance:420,lifetimePoints:800}});
        expect(searches()).toBe(1);
        expect(mockFetch.mock.calls.some(([input])=>new URL(String(input)).pathname==="/v2/loyalty/accounts/account-one")).toBe(false);
        // The stored row holds no phone number in clear.
        const row=(await pool.query("SELECT * FROM square_loyalty_snapshots")).rows[0];
        expect(JSON.stringify(row)).not.toContain("5555550123");
        expect(row).toMatchObject({balance:420,loyalty_account_id:"account-one",merchant_id:merchant});
      });

      it("serves simultaneous app and dashboard reads, on any instance, from one Square read",async()=>{
        const token=await eligibleMember();
        mockFetch.mockClear();searchDelayMs=300;
        const [a,b,c,d,e]=await Promise.all([me(token),me(token),ownerLookup(),me(token),ownerLookup()]);
        searchDelayMs=0;
        for(const res of [a,b,c,d,e]){expect(res.status).toBe(200);expect(res.body.account.balance).toBe(420);}
        expect(searches()).toBe(1);
        expect([a,b,c,d,e].filter(res=>res.body.freshness==="live")).toHaveLength(1);
        expect(new Set([a,b,c,d,e].map(res=>res.body.syncedAt)).size).toBe(1);
        // Another instance reuses the shared confirmation instead of reading Square again.
        await asOtherInstance();
        const before=searches();
        const elsewhere=await me(token).expect(200);
        expect(elsewhere.body).toMatchObject({freshness:"cached",syncedAt:a.body.syncedAt,account:{balance:420}});
        expect(searches()).toBe(before);
      });

      it("refreshes after earning and redemption notifications, and not for duplicates or other accounts",async()=>{
        const token=await eligibleMember();
        const first=await me(token).expect(200);
        expect(first.body.freshness).toBe("live");
        mockFetch.mockClear();
        // Another member's activity at the same restaurant does not invalidate this balance.
        await signedNotification(loyaltyEvent("other-account-earn",new Date().toISOString(),"ACCUMULATE_POINTS","account-two"),"production").expect(200);
        expect((await me(token).expect(200)).body.freshness).toBe("cached");
        expect(searches()).toBe(0);
        // Earning.
        await signedNotification(loyaltyEvent("earn-1",new Date().toISOString()),"production").expect(200);
        squareBalance=445;
        const earned=await me(token).expect(200);
        expect(earned.body).toMatchObject({freshness:"live",account:{balance:445}});
        expect(BigInt(earned.body.eventCursor)).toBeGreaterThan(BigInt(first.body.eventCursor));
        expect(searches()).toBe(1);
        // A duplicate delivery of the same notification changes nothing.
        await signedNotification(loyaltyEvent("earn-1",new Date().toISOString()),"production").expect(200);
        expect((await me(token).expect(200)).body).toMatchObject({freshness:"cached",account:{balance:445}});
        expect(searches()).toBe(1);
        // Redemption, delivered out of order (created before the earn), still invalidates.
        await signedNotification(loyaltyEvent("redeem-1",new Date(Date.now()-3600_000).toISOString(),"REDEEM_REWARD"),"production").expect(200);
        squareBalance=345;
        const redeemed=await ownerLookup().expect(200);
        expect(redeemed.body).toMatchObject({freshness:"live",account:{balance:345}});
        expect(searches()).toBe(2);
        // The app sees the dashboard's confirmation without another Square read.
        expect((await me(token).expect(200)).body).toMatchObject({freshness:"cached",account:{balance:345},syncedAt:redeemed.body.syncedAt});
        expect(searches()).toBe(2);
        // Program changes invalidate every member's balance and the cached program details.
        const catalogBefore=callsTo("/v2/catalog/object/pricing-1");
        await signedNotification(programEvent("program-1"),"production").expect(200);
        expect((await me(token).expect(200)).body.freshness).toBe("live");
        expect(searches()).toBe(3);
        expect(callsTo("/v2/catalog/object/pricing-1")).toBe(catalogBefore+1);
      });

      it("coalesces a burst of notifications into spaced refreshes",async()=>{
        const token=await eligibleMember();
        await me(token).expect(200);
        mockFetch.mockClear();
        for(const id of ["burst-1","burst-2","burst-3","burst-4"])
          await signedNotification(loyaltyEvent(id,new Date().toISOString()),"production").expect(200);
        squareBalance=520;
        const started=Date.now();
        const reads=await Promise.all([me(token),me(token),ownerLookup(),me(token)]);
        for(const res of reads){expect(res.status).toBe(200);expect(res.body.account.balance).toBe(520);}
        expect(searches()).toBe(1);
        // The refresh waited out the 2-second spacing since the previous confirmation.
        expect(Date.now()-started).toBeLessThan(8000);
      });

      it("recovers from a short Square rate limit with one bounded retry",async()=>{
        const token=await eligibleMember();
        mockFetch.mockClear();
        rateLimitPath="/v2/loyalty/accounts/search";rateLimitRetryAfter="1";rateLimitOnce=true;
        const read=await me(token).expect(200);
        expect(read.body).toMatchObject({freshness:"live",account:{balance:420}});
        expect(searches()).toBe(2);
      });

      it("shares a longer back-off across instances, serves the confirmed balance as stale, then recovers",async()=>{
        const token=await eligibleMember();
        const first=await me(token).expect(200);
        await signedNotification(loyaltyEvent("throttled-earn",new Date().toISOString()),"production").expect(200);
        squareBalance=470;rateLimitPath="/v2/loyalty/accounts/search";rateLimitRetryAfter="20";
        await new Promise(r=>setTimeout(r,2100));
        mockFetch.mockClear();
        const stale=await me(token).expect(200);
        expect(stale.headers["retry-after"]).toBe("20");
        expect(stale.body).toMatchObject({freshness:"stale",account:{balance:420},syncedAt:first.body.syncedAt,
          eventCursor:first.body.eventCursor,retryAfterSeconds:20});
        expect(searches()).toBe(1);
        // History is not requested while the back-off lasts.
        expect(callsTo("/v2/loyalty/events/search")+callsTo("/v2/loyalty/rewards/search")).toBe(0);
        // Another instance honors the shared back-off: no Square call, same honest stale balance.
        await asOtherInstance();
        const owners=await ownerLookup().expect(200);
        expect(owners.body).toMatchObject({freshness:"stale",account:{balance:420},syncedAt:first.body.syncedAt});
        expect(Number(owners.headers["retry-after"])).toBeGreaterThan(0);
        expect(mockFetch.mock.calls.length).toBe(1);
        // A phone with no confirmed balance gets an explicit rate-limit error, never a number.
        await pool.query("UPDATE square_loyalty_snapshots SET confirmed_at=now()-interval '16 minutes'");
        const limited=await me(token).expect(503);
        expect(limited.body).toMatchObject({error:"SQUARE_RATE_LIMITED",retryAfterSeconds:expect.any(Number)});
        expect(JSON.stringify(limited.body)).not.toContain("420");
        expect(mockFetch.mock.calls.length).toBe(1);
        // When the back-off ends, the next read confirms the new balance.
        rateLimitPath="";
        await pool.query("UPDATE square_rate_limits SET until=now()-interval '1 second'");
        await resetSquareRateLimitsForTests({localOnly:true});
        expect((await me(token).expect(200)).body).toMatchObject({freshness:"live",account:{balance:470}});
      });

      it("stops serving stored balances when the connection is revoked or disconnected",async()=>{
        const token=await eligibleMember();
        await me(token).expect(200);
        await ownerLookup().expect(200);
        expect(await storedRows()).toBe(1);
        // Square reports the token revoked during a refresh: rows are dropped and nothing stale is served.
        await signedNotification(loyaltyEvent("revoked-earn",new Date().toISOString()),"production").expect(200);
        failPath="/v2/loyalty/accounts/search";failStatus=401;
        await new Promise(r=>setTimeout(r,2100));
        const revoked=await me(token);
        expect(revoked.status).toBeGreaterThanOrEqual(500);
        expect(revoked.body).not.toHaveProperty("account");
        expect(await storedRows()).toBe(0);
        failPath="";
        // A fresh read stores a new row; disconnecting removes it and blocks reads without calling Square.
        resetSellerVerificationsForTests();
        await me(token).expect(200);
        expect(await storedRows()).toBe(1);
        const state=await squareState(f.tenant,"production");
        await disconnectSquare(f.tenant,"production",state.generation);
        expect(await storedRows()).toBe(0);
        mockFetch.mockClear();
        const after=await me(token);
        expect(after.status).not.toBe(200);
        expect(after.body).not.toHaveProperty("account");
        const ownerAfter=await ownerLookup();
        expect(ownerAfter.status).not.toBe(200);
        expect(searches()).toBe(0);
      });
    });

    it("serves the last confirmed snapshot as stale, or a rate-limit error, when the account read is rate-limited",async()=>{
      const token=await eligibleMember();
      const first=await me(token).expect(200);
      await signedNotification(loyaltyEvent("stale-trigger",new Date().toISOString()),"production").expect(200);
      squareBalance=999;rateLimitPath="/v2/loyalty/accounts/search";rateLimitRetryAfter="20";
      const stale=await me(token).expect(200);
      expect(stale.headers["retry-after"]).toBe("20");
      expect(stale.body).toMatchObject({freshness:"stale",retryAfterSeconds:20,account:{balance:420},syncedAt:first.body.syncedAt,eventCursor:first.body.eventCursor});
      await clearMemberSnapshotCacheForTests();
      const limited=await me(token).expect(503);
      expect(limited.headers["retry-after"]).toMatch(/^\d+$/);
      expect(limited.body).toMatchObject({error:"SQUARE_RATE_LIMITED",retryAfterSeconds:expect.any(Number),accountMatch:null,eligibility:{status:"eligible"}});
      expect(limited.body).not.toHaveProperty("account");
      expect(JSON.stringify(limited.body)).not.toContain("999");
    });

    it("does not mark the seller connection broken when a status refresh is rate-limited",async()=>{
      await readyProduction();
      rateLimitPath="/oauth2/token/status";
      const state=await refreshSquare(f.tenant,"production");
      expect(state.status).toBe("connected");
      const row=(await pool.query("SELECT status,access_ciphertext IS NOT NULL AS has_token,last_error FROM tenant_square_connections WHERE tenant_id=$1 AND environment='production'",[f.tenant])).rows[0];
      expect(row).toEqual({status:"connected",has_token:true,last_error:"rate_limited"});
    });

    describe("seller verification reuse",()=>{
      const statusChecks=()=>mockFetch.mock.calls.filter(([input])=>new URL(String(input)).pathname==="/oauth2/token/status").length;
      async function testers(...indexes:number[]){
        await readyProduction();
        const phones=["+15555550123","+15555550199","+15555550177"];
        const tokens:string[]=[];
        for(const i of indexes){
          await pool.query("UPDATE members SET phone=$1,phone_verified_at=now(),status='active' WHERE id=$2",[phones[i],f.members[i].id]);
          await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId:f.members[i].id}).expect(201);
          tokens.push(await memberToken(f.members[i].id));
        }
        await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
        resetSellerVerificationsForTests();await clearMemberSnapshotCacheForTests();mockFetch.mockClear();
        return tokens;
      }

      it("reuses one recent verification across closely spaced reads and enrollment, then expires it",async()=>{
        const [kevinLike,newcomer]=await testers(0,1);
        await me(kevinLike).expect(200);
        expect(statusChecks()).toBe(1);
        await clearMemberSnapshotCacheForTests();
        await me(kevinLike).expect(200);
        expect((await request(app).post("/api/me/square-loyalty/enrollment").set("Authorization",`Bearer ${newcomer}`)
          .send({confirmEnrollment:true}).expect(200)).body.status).toBe("created");
        expect(statusChecks()).toBe(1);
        // Expired after the TTL: the next read verifies again.
        const realNow=Date.now;
        const spy=vi.spyOn(Date,"now").mockImplementation(()=>realNow()+SELLER_VERIFICATION_TTL_MS+1000);
        try{await clearMemberSnapshotCacheForTests();await me(kevinLike).expect(200);}finally{spy.mockRestore();}
        expect(statusChecks()).toBe(2);
        // Eligibility is still enforced on every request despite a recent verification.
        await owner.delete(pilotRoute+"/testers/"+f.members[0].id).set("Origin",origin).expect(200);
        await me(kevinLike).expect(403);
        await owner.put(pilotRoute).set("Origin",origin).send({enabled:false}).expect(200);
        await request(app).post("/api/me/square-loyalty/enrollment").set("Authorization",`Bearer ${newcomer}`)
          .send({confirmEnrollment:true}).expect(403);
        expect(statusChecks()).toBe(2);
      });

      it("deduplicates concurrent verification for parallel requests",async()=>{
        const tokens=await testers(0,1,2);
        const results=await Promise.all([...tokens,...tokens].map(t=>me(t)));
        expect(results.map(r=>r.status).sort()).toEqual([200,200,404,404,404,404]);
        expect(statusChecks()).toBe(1);
      });

      it("drops reuse on revocation and on reconnecting a different merchant",async()=>{
        const [kevinLike]=await testers(0);
        await me(kevinLike).expect(200);
        // Square revokes the token: the read fails and the verification is discarded.
        failPath="/v2/loyalty/accounts/search";failStatus=401;await clearMemberSnapshotCacheForTests();
        expect((await me(kevinLike).expect(503)).body).toMatchObject({error:"SQUARE_LOYALTY_UNAVAILABLE",temporary:false});
        failPath="";await clearMemberSnapshotCacheForTests();
        const oldChannel=(await me(kevinLike).expect(200)).body.channelToken;
        expect(statusChecks()).toBe(2);
        // Owner reconnects another merchant: the old verification can never be reused for it.
        merchant="merchant-replacement";await readyProduction();
        const before=statusChecks();
        await clearMemberSnapshotCacheForTests();
        const swapped=await me(kevinLike);
        expect(statusChecks()).toBe(before+1);
        expect(swapped.status).toBe(200);
        // Updates bound to the previous merchant are refused.
        expect((await me(kevinLike,`/events?channel=${encodeURIComponent(oldChannel)}`).expect(401)).body.error).toBe("SQUARE_LOYALTY_CHANNEL_INVALID");
        merchant="merchant-synthetic";
      });

      it("never shares a verification across restaurants, merchants or environments",async()=>{
        const {verifiedSeller,configured}=await import("../src/server/square/provider");
        scopes=[...SQUARE_SCOPES];appId="synthetic-production-app";
        const production=configured("production"),sandbox=configured("sandbox");
        mockFetch.mockClear();
        await verifiedSeller(production,"synthetic-token",{tenantId:f.tenant,merchantId:merchant,generation:1});
        await verifiedSeller(production,"synthetic-token",{tenantId:f.tenant,merchantId:merchant,generation:1});
        expect(statusChecks()).toBe(1);
        await verifiedSeller(production,"synthetic-token",{tenantId:otherTenant,merchantId:merchant,generation:1});
        await verifiedSeller(production,"synthetic-token",{tenantId:f.tenant,merchantId:merchant,generation:2});
        await verifiedSeller(production,"synthetic-token-renewed",{tenantId:f.tenant,merchantId:merchant,generation:1});
        appId="synthetic-sandbox-app";
        await verifiedSeller(sandbox,"synthetic-token",{tenantId:f.tenant,merchantId:merchant,generation:1});
        expect(statusChecks()).toBe(5);
        // A token reporting another merchant is never accepted or kept.
        await expect(verifiedSeller(production,"synthetic-token",{tenantId:f.tenant,merchantId:"merchant-other",generation:1}))
          .rejects.toMatchObject({reason:"authorization"});
        await expect(verifiedSeller(production,"synthetic-token",{tenantId:f.tenant,merchantId:"merchant-other",generation:1}))
          .rejects.toMatchObject({reason:"authorization"});
        expect(statusChecks()).toBe(7);
      });

      it("looks up the member's account before optional promotions and skips them when the lookup fails",async()=>{
        const [kevinLike]=await testers(0);
        const paths=()=>mockFetch.mock.calls.map(([input])=>new URL(String(input)).pathname);
        await me(kevinLike).expect(200);
        const order=paths();
        const search=order.indexOf("/v2/loyalty/accounts/search");
        const firstPromotion=order.findIndex(p=>p.endsWith("/promotions"));
        expect(search).toBeGreaterThan(-1);
        expect(firstPromotion).toBeGreaterThan(search);
        // A rate-limited lookup makes no further Square calls for that read.
        rateLimitPath="/v2/loyalty/accounts/search";await clearMemberSnapshotCacheForTests();mockFetch.mockClear();
        await me(kevinLike).expect(503);
        expect(paths().some(p=>p.endsWith("/promotions"))).toBe(false);
        rateLimitPath="";await resetSquareRateLimitsForTests();
      });

      it("treats a Square 503 as a temporary service failure, not a rate limit, and logs safe response facts",async()=>{
        const [kevinLike]=await testers(0);
        const {logger}=await import("../src/lib/logger");
        const warn=vi.spyOn(logger,"warn");
        try{
          unavailablePath="/v2/loyalty/accounts/search";
          const failed=await me(kevinLike).expect(502);
          expect(failed.body).toMatchObject({error:"SQUARE_PROVIDER_UNAVAILABLE",temporary:true});
          expect(failed.headers["retry-after"]).toBeUndefined();
          const logged=warn.mock.calls.map(c=>JSON.stringify(c));
          const entry=logged.find(l=>l.includes('"category":"loyalty_account_search"')&&l.includes('"httpStatus":503'));
          expect(entry).toBeDefined();
          expect(entry).toContain('"errorCodes":["SERVICE_UNAVAILABLE"]');
          expect(entry).toContain('"errorCategories":["API_ERROR"]');
          expect(entry).toContain('"retryAfterHeader":true');
          expect(entry).toContain('"reason":"provider"');
          expect(logged.some(l=>l.includes('"reason":"rate_limited"'))).toBe(false);
          for(const line of logged)expect(line).not.toMatch(/DO_NOT_EXPOSE|555555|synthetic-access|Bearer/);
          // No rate-limit backoff was started: the next read reaches Square and succeeds.
          unavailablePath="";await clearMemberSnapshotCacheForTests();mockFetch.mockClear();
          await me(kevinLike).expect(200);
          expect(mockFetch.mock.calls.length).toBeGreaterThan(0);
          // A genuine 429 records its status, Square's code and the Retry-After header.
          rateLimitPath="/v2/loyalty/accounts/search";await clearMemberSnapshotCacheForTests();warn.mockClear();
          await me(kevinLike).expect(503);
          const limited=warn.mock.calls.map(c=>JSON.stringify(c)).find(l=>l.includes("Square rate limited a call"));
          expect(limited).toContain('"httpStatus":429');
          expect(limited).toContain('"errorCodes":["RATE_LIMITED"]');
          expect(limited).toContain('"retryAfterHeader":true');
          expect(limited).not.toMatch(/DO_NOT_EXPOSE/);
        }finally{warn.mockRestore();rateLimitPath="";await resetSquareRateLimitsForTests();}
      });

      it("reports Square rate limits as temporary, honors Retry-After and logs only the operation category",async()=>{
        const [kevinLike,newcomer]=await testers(0,1);
        const {logger}=await import("../src/lib/logger");
        const warn=vi.spyOn(logger,"warn");
        try{
          rateLimitPath="/oauth2/token/status";rateLimitRetryAfter="25";
          const limited=await me(kevinLike).expect(503);
          expect(limited.headers["retry-after"]).toBe("25");
          expect(limited.body).toMatchObject({error:"SQUARE_RATE_LIMITED",temporary:true,retryAfterSeconds:25,eligibility:{eligible:true,status:"eligible"}});
          expect(limited.body.message).toContain("25 seconds");
          expect(limited.body.message).not.toMatch(/disconnect|unavailable for this restaurant/i);
          // During the backoff no further Square calls are made, and the restaurant stays connected.
          rateLimitPath="";
          const calls=mockFetch.mock.calls.length;
          const enrollLimited=await request(app).post("/api/me/square-loyalty/enrollment").set("Authorization",`Bearer ${newcomer}`)
            .send({confirmEnrollment:true}).expect(503);
          expect(enrollLimited.body).toMatchObject({error:"SQUARE_RATE_LIMITED",temporary:true});
          expect(enrollLimited.body.message).toContain("Try joining again");
          expect(mockFetch.mock.calls.length).toBe(calls);
          expect((await pool.query("SELECT status FROM tenant_square_connections WHERE tenant_id=$1 AND environment='production'",[f.tenant])).rows[0].status).toBe("connected");
          expect((await me(kevinLike,"/eligibility").expect(200)).body.status).toBe("eligible");
          const logged=warn.mock.calls.map(c=>JSON.stringify(c));
          expect(logged.some(l=>l.includes('"category":"oauth_token_status"')&&l.includes('"reason":"rate_limited"'))).toBe(true);
          for(const line of logged){
            expect(line).not.toMatch(/555555|synthetic-access|Bearer/);
          }
        }finally{warn.mockRestore();}
        await resetSquareRateLimitsForTests();
        await me(kevinLike).expect(200);
      });
    });

    describe("in-app enrollment",()=>{
      const enroll=(token:string,body:unknown={confirmEnrollment:true})=>request(app).post("/api/me/square-loyalty/enrollment")
        .set("Authorization",`Bearer ${token}`).send(body as any);
      const enrollmentState=(token:string)=>me(token,"/enrollment");
      const pointWrites=()=>mockFetch.mock.calls.filter(([input,init])=>init?.method==="POST"&&
        /\/v2\/loyalty\/(accounts\/[^/]+\/(accumulate|adjust)|rewards(\/[^/]+\/redeem)?$)/.test(new URL(String(input)).pathname));
      const enrollmentRow=async(memberId:string)=>(await pool.query("SELECT * FROM square_loyalty_enrollments WHERE member_id=$1",[memberId])).rows[0];
      async function listed(index:number,phone?:string){
        const memberId=f.members[index].id;
        if(phone)await pool.query("UPDATE members SET phone=$1,phone_verified_at=now(),status='active' WHERE id=$2",[phone,memberId]);
        await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId}).expect(201);
        return {memberId,token:await memberToken(memberId)};
      }
      async function pilotOn(){await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);}
      afterEach(()=>{expect(pointWrites()).toEqual([]);});

      it("links an existing account without creating or changing points, and stays linked on retry",async()=>{
        await readyProduction();
        const {memberId,token}=await listed(0);await pilotOn();
        expect((await enrollmentState(token).expect(200)).body).toMatchObject({status:"not_started",outcome:null});
        const first=await enroll(token).expect(200);
        expect(first.body).toMatchObject({status:"linked",outcome:"existing_account",retryAfterSeconds:null,eligibility:{status:"eligible"}});
        expect(JSON.stringify(first.body)).not.toContain("account-one");
        expect(createBodies).toEqual([]);
        const again=await enroll(token).expect(200);
        expect(again.body).toMatchObject({status:"linked",outcome:"existing_account"});
        expect(createBodies).toEqual([]);
        expect(await enrollmentRow(memberId)).toMatchObject({state:"linked",loyalty_account_id:"account-one",merchant_id:"merchant-synthetic",
          program_id:"synthetic-program",phone:"+15555550123",environment:"production",create_attempts:0});
        expect((await enrollmentState(token).expect(200)).body).toMatchObject({status:"linked",outcome:"existing_account"});
        expect((await me(token).expect(200)).body.account).toMatchObject({balance:420,lifetimePoints:800});
      });

      it("creates a new account only after a complete search finds none, sending only the program and phone",async()=>{
        await readyProduction();
        const {memberId,token}=await listed(1,"+15555550199");await pilotOn();
        await me(token).expect(404);
        const created=await enroll(token).expect(200);
        expect(created.body).toMatchObject({status:"created",outcome:"new_account"});
        expect(createBodies).toHaveLength(1);
        const row=await enrollmentRow(memberId);
        expect(createBodies[0]).toEqual({loyalty_account:{program_id:"synthetic-program",mapping:{phone_number:"+15555550199"}},
          idempotency_key:`tenvo-sqle-${row.operation_id}`});
        expect(row).toMatchObject({state:"created",create_attempts:1});
        // The snapshot cache was cleared; the new account shows Square's own zero balance.
        expect((await me(token).expect(200)).body).toMatchObject({freshness:"live",account:{balance:0}});
        expect((await enroll(token).expect(200)).body).toMatchObject({status:"created",outcome:"new_account"});
        expect(createBodies).toHaveLength(1);
        // An incomplete search never counts as "no account".
        await pool.query("DELETE FROM square_loyalty_enrollments");createdAccounts.clear();
        const original=mockFetch.getMockImplementation()!;
        mockFetch.mockImplementation(async(input:any,init:any)=>new URL(String(input)).pathname==="/v2/loyalty/accounts/search"
          ?new Response(JSON.stringify({cursor:"more"})):original(input,init));
        await enroll(token).expect(502);
        mockFetch.mockImplementation(original);
        expect(createBodies).toHaveLength(1);
      });

      it("creates exactly one account under concurrent retries from several devices",async()=>{
        await readyProduction();
        const {memberId,token}=await listed(1,"+15555550199");await pilotOn();
        const second=await memberToken(memberId);
        createMode="slow";
        const results=await Promise.all([token,second,token,second,token].map(t=>enroll(t)));
        for(const r of results)expect([200,202]).toContain(r.status);
        expect(results.filter(r=>r.status===202).every(r=>r.body.status==="pending"&&Number(r.headers["retry-after"])>0)).toBe(true);
        expect(createBodies).toHaveLength(1);
        createMode="ok";
        expect((await enroll(second).expect(200)).body.status).toBe("created");
        expect(createBodies).toHaveLength(1);
        expect((await pool.query("SELECT count(*)::int n FROM square_loyalty_enrollments")).rows[0].n).toBe(1);
      });

      it("recovers from uncertain create outcomes with the same operation identity",async()=>{
        await readyProduction();
        const {memberId,token}=await listed(1,"+15555550199");await pilotOn();
        // Square never received/applied the create: pending, then the retry reuses the same key.
        createMode="error_no_create";
        const first=await enroll(token).expect(202);
        expect(first.body).toMatchObject({status:"pending",outcome:null,retryAfterSeconds:expect.any(Number)});
        expect((await enrollmentState(token).expect(200)).body.status).toBe("pending");
        createMode="ok";
        expect((await enroll(token).expect(200)).body.status).toBe("created");
        expect(createBodies).toHaveLength(2);
        expect(createBodies[1].idempotency_key).toBe(createBodies[0].idempotency_key);
        expect((await enrollmentRow(memberId)).create_attempts).toBe(2);
        // Square applied the create but the response was lost: the follow-up search links it, no second create.
        await pool.query("DELETE FROM square_loyalty_enrollments");createdAccounts.clear();createBodies=[];
        createMode="error_after_create";
        expect((await enroll(token).expect(200)).body).toMatchObject({status:"linked",outcome:"existing_account"});
        expect(createBodies).toHaveLength(1);
        createMode="ok";
        expect((await enroll(token).expect(200)).body.status).toBe("linked");
        expect(createBodies).toHaveLength(1);
      });

      it("links the cashier's account when the register enrolls the same phone first",async()=>{
        await readyProduction();
        const {memberId,token}=await listed(1,"+15555550199");await pilotOn();
        createMode="cashier_race";
        expect((await enroll(token).expect(200)).body).toMatchObject({status:"linked",outcome:"existing_account"});
        expect(await enrollmentRow(memberId)).toMatchObject({state:"linked",loyalty_account_id:"cashier-0199"});
        expect(createBodies).toHaveLength(1);
      });

      it("never creates after a rate limit, ambiguous match or revoked authorization",async()=>{
        await readyProduction();
        const {token}=await listed(1,"+15555550199");await pilotOn();
        rateLimitPath="/v2/loyalty/accounts/search";
        const limited=await enroll(token).expect(503);
        expect(limited.body).toMatchObject({error:"SQUARE_RATE_LIMITED",retryAfterSeconds:12});
        rateLimitPath="";await resetSquareRateLimitsForTests();
        const zero=await listed(0);ambiguousPhone=true;
        expect((await enroll(zero.token).expect(409)).body).toMatchObject({error:"SQUARE_ACCOUNT_AMBIGUOUS",accountMatch:"ambiguous"});
        ambiguousPhone=false;
        // Revoked at Square: every call with the token now fails, even while a verification is recent.
        failPath="/v2/loyalty/accounts/search";failStatus=401;
        expect((await enroll(token).expect(503)).body.error).toBe("SQUARE_LOYALTY_UNAVAILABLE");
        failPath="";
        // Missing LOYALTY_WRITE: linking is still possible, creating is not.
        await pool.query("UPDATE tenant_square_connections SET permissions=permissions-'LOYALTY_WRITE' WHERE environment='production'");
        scopes=SQUARE_SCOPES.filter(s=>s!=="LOYALTY_WRITE");
        expect((await enroll(token).expect(503)).body.error).toBe("SQUARE_LOYALTY_UNAVAILABLE");
        expect((await enroll(zero.token).expect(200)).body.status).toBe("linked");
        expect(createBodies).toEqual([]);
      });

      it("rejects mismatched provider responses and other sellers or environments",async()=>{
        await readyProduction();
        const {memberId,token}=await listed(1,"+15555550199");await pilotOn();
        // Square answers the create for another program: nothing is linked.
        createMode="mismatch";
        expect((await enroll(token).expect(502)).body.error).toBe("SQUARE_PROVIDER_UNAVAILABLE");
        expect(await enrollmentRow(memberId)).toMatchObject({state:"creating",loyalty_account_id:null,last_error:"mismatched_response"});
        // A search row from another program is rejected, not linked and not treated as "none".
        createMode="ok";searchProgramOverride="another-restaurant-program";
        const before=createBodies.length;
        expect((await enroll(token).expect(202)).body.status).toBe("pending");
        expect(createBodies).toHaveLength(before);
        const zero=await listed(0);
        expect((await enroll(zero.token).expect(502)).body.error).toBe("SQUARE_PROVIDER_UNAVAILABLE");
        await me(zero.token).expect(502);
        searchProgramOverride=null;
        // The token now reports another merchant: fail closed once the check is repeated.
        merchant="merchant-intruder";resetSellerVerificationsForTests();
        expect((await enroll(zero.token).expect(503)).body.error).toBe("SQUARE_LOYALTY_UNAVAILABLE");
        merchant="merchant-synthetic";
        // Only a sandbox connection would remain: the production pilot is unavailable and nothing is called.
        await pool.query(`INSERT INTO tenant_square_connections(tenant_id,environment,status,merchant_id)
          VALUES($1,'sandbox','connected','merchant-synthetic') ON CONFLICT (tenant_id,environment) DO NOTHING`,[f.tenant]);
        await pool.query("UPDATE tenant_square_connections SET status='disconnected' WHERE environment='production'");
        mockFetch.mockClear();
        expect((await enroll(zero.token).expect(503)).body.error).toBe("SQUARE_LOYALTY_UNAVAILABLE");
        expect(mockFetch.mock.calls.length).toBe(0);
      });

      it("rejects client-supplied identity and members outside the pilot",async()=>{
        await readyProduction();
        const {token}=await listed(0);
        const unlisted=await memberToken(f.members[2].id);
        await pool.query("UPDATE members SET phone=$1,phone_verified_at=now() WHERE id=$2",["+15555550177",f.members[2].id]);
        mockFetch.mockClear();
        await enroll(token).expect(403);
        await pilotOn();
        for(const body of [{},{confirmEnrollment:"true"},{confirmEnrollment:false},{confirmEnrollment:true,phone:"+15555550199"},
          {confirmEnrollment:true,merchantId:"merchant-other"},{confirmEnrollment:true,memberId:f.members[1].id},[true]]){
          expect((await enroll(token,body).expect(400)).body.error).toBe("ENROLLMENT_CONFIRMATION_REQUIRED");
        }
        await request(app).post("/api/me/square-loyalty/enrollment").send({confirmEnrollment:true}).expect(401);
        expect((await enroll(unlisted).expect(403)).body.error).toBe("SQUARE_LOYALTY_NOT_ENABLED");
        // Same phone at another restaurant: its own pilot is off and it never reaches this seller.
        const foreign=(await pool.query("INSERT INTO members(tenant_id,name,email,phone,phone_verified_at,status) VALUES($1,'Other diner','enroll-foreign@example.test','+15555550123',now(),'active') RETURNING id",[otherTenant])).rows[0].id;
        expect((await enroll(await memberToken(foreign,otherTenant)).expect(403)).body.error).toBe("SQUARE_LOYALTY_NOT_ENABLED");
        await pool.query("DELETE FROM members WHERE id=$1",[foreign]);
        // Unverified phone after listing.
        await pool.query("UPDATE members SET phone_verified_at=NULL WHERE id=$1",[f.members[0].id]);
        expect((await enroll(token).expect(409)).body.error).toBe("VERIFIED_PHONE_REQUIRED");
        expect(mockFetch.mock.calls.length).toBe(0);
        expect(createBodies).toEqual([]);
      });

      it("starts a new operation when the verified phone changes and drops the old channel",async()=>{
        await readyProduction();
        const {memberId,token}=await listed(1,"+15555550199");await pilotOn();
        createMode="error_no_create";
        await enroll(token).expect(202);
        const oldRow=await enrollmentRow(memberId);
        createMode="ok";
        await pool.query("UPDATE members SET phone=$1,phone_verified_at=now() WHERE id=$2",["+15555550188",memberId]);
        expect((await enrollmentState(token).expect(200)).body.status).toBe("not_started");
        expect((await enroll(token).expect(200)).body.status).toBe("created");
        const newRow=await enrollmentRow(memberId);
        expect(newRow.operation_id).not.toBe(oldRow.operation_id);
        expect(newRow).toMatchObject({phone:"+15555550188",create_attempts:1});
        expect(createBodies.at(-1)).toMatchObject({loyalty_account:{mapping:{phone_number:"+15555550188"}},idempotency_key:`tenvo-sqle-${newRow.operation_id}`});
        // A channel issued for the old phone is refused after the change.
        await pool.query("UPDATE members SET phone=$1,phone_verified_at=now() WHERE id=$2",["+15555550123",f.members[0].id]);
        const kevinLike=await listed(0);
        const snapshot=await me(kevinLike.token).expect(200);
        await pool.query("UPDATE members SET phone=$1,phone_verified_at=now() WHERE id=$2",["+15555550166",f.members[0].id]);
        expect((await me(kevinLike.token,`/events?channel=${encodeURIComponent(snapshot.body.channelToken)}`).expect(401)).body.error)
          .toBe("SQUARE_LOYALTY_CHANNEL_INVALID");
        // The cached snapshot for the old phone is never served for the new one.
        await me(kevinLike.token).expect(404);
      });

      it("isolates cache and live updates to the current merchant connection",async()=>{
        await readyProduction();
        const {token}=await listed(0);await pilotOn();
        const first=await me(token).expect(200);
        // A notification from another merchant is unmatched; an old-merchant row for this restaurant is never streamed.
        await signedNotification({...loyaltyEvent("foreign-merchant",new Date().toISOString()),merchant_id:"merchant-elsewhere"},"production").expect(200);
        await pool.query(`INSERT INTO square_webhook_events(tenant_id,environment,merchant_id,event_id,event_type,event_created_at,loyalty_account_id,scope)
          VALUES($1,'production','merchant-previous','old-merchant-event','loyalty.event.created',now(),'account-one','account')`,[f.tenant]);
        await signedNotification(loyaltyEvent("own-merchant",new Date().toISOString()),"production").expect(200);
        const updates=await readSquareLoyaltyUpdates(f.tenant,"production","account-one",first.body.eventCursor,"merchant-synthetic");
        expect(updates.rows.map((r:any)=>r.event_type)).toEqual(["loyalty.event.created"]);
        const events=await pool.query("SELECT event_id FROM square_webhook_events WHERE id=$1::bigint",[updates.rows[0].id]);
        expect(events.rows[0].event_id).toBe("own-merchant");
        // Cached within the window, but a reconnect (new authorization generation) forces a fresh read.
        const cached=await me(token).expect(200);
        expect(cached.body.freshness).toBe("live");
        expect((await me(token).expect(200)).body.freshness).toBe("cached");
        await readyProduction();
        await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
        expect((await me(token).expect(200)).body.freshness).toBe("live");
        // The old channel was bound to the previous authorization's merchant; same merchant reconnect keeps working.
        const channel=(await me(token).expect(200)).body.channelToken;
        merchant="merchant-replacement";await readyProduction();
        await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
        expect((await me(token,`/events?channel=${encodeURIComponent(channel)}`).expect(401)).body.error).toBe("SQUARE_LOYALTY_CHANNEL_INVALID");
      });
    });

    it("leaves Kevin-style seller state, balances and rewards-test tables untouched",async()=>{
      await readyProduction();
      const before=(await pool.query("SELECT generation,status,merchant_id,access_ciphertext,selected_location_ids FROM tenant_square_connections WHERE tenant_id=$1 AND environment='production'",[f.tenant])).rows[0];
      const memberId=f.members[0].id;
      await owner.post(pilotRoute+"/testers").set("Origin",origin).send({memberId}).expect(201);
      await owner.put(pilotRoute).set("Origin",origin).send({enabled:true}).expect(200);
      await me(await memberToken(memberId)).expect(200);
      await owner.put(pilotRoute).set("Origin",origin).send({enabled:false}).expect(200);
      const after=(await pool.query("SELECT generation,status,merchant_id,access_ciphertext,selected_location_ids FROM tenant_square_connections WHERE tenant_id=$1 AND environment='production'",[f.tenant])).rows[0];
      expect(after).toEqual(before);
      const posts=mockFetch.mock.calls.filter(([,init])=>init?.method==="POST").map(([input])=>new URL(String(input)).pathname);
      expect(posts.filter(p=>!["/oauth2/token","/oauth2/token/status","/v2/loyalty/accounts/search","/v2/loyalty/events/search","/v2/loyalty/rewards/search"].includes(p))).toEqual([]);
    });
  });
  it("requires explicit disconnect confirmation and current generation",async()=>{
    const status=await connect();
    await owner.post(route+"/disconnect").set("Origin",origin).send({generation:status.generation}).expect(400);
    await owner.post(route+"/disconnect").set("Origin",origin).send({confirmed:true,generation:status.generation-1}).expect(409);
    expect(revokeCalls).toBe(0);
  });
  it("revokes and clears credentials/pending states only for current restaurant/environment",async()=>{
    const status=await connect();await beginSquare(otherTenant,f.owner.id,"other","production");
    const result=await owner.post(route+"/disconnect").set("Origin",origin).send({confirmed:true,generation:status.generation}).expect(200);
    expect(result.body).toMatchObject({status:"disconnected",merchant:null,selectedLocationIds:[],rewardsActive:false});expect(revokeCalls).toBe(1);
    expect((await pool.query("SELECT count(*)::int AS n FROM square_oauth_states WHERE tenant_id=$1",[otherTenant])).rows[0].n).toBe(1);
  });
  it("does not claim disconnect success if Square revocation fails",async()=>{
    const status=await connect();failPath="/oauth2/revoke";
    await owner.post(route+"/disconnect").set("Origin",origin).send({confirmed:true,generation:status.generation}).expect(502);
    expect((await squareState(f.tenant,"sandbox")).status).toBe("connected");
  });
  it("reconnect replaces seller identity and clears old location choices",async()=>{
    let status=await connect();await selectSquareLocations(f.tenant,"sandbox",merchant,["active-a"],status.generation);
    merchant="merchant-replacement";status=await connect();
    expect(status.merchant?.id).toBe("merchant-replacement");expect(status.selectedLocationIds).toEqual([]);
  });
});
